// Floor exercises and weight lifting (docs/gym.md): push-ups (and knee push-ups), sit-ups / crunches, a forearm plank,
// burpees, and lifting with a dumbbell / barbell prop (bicep curls, a shoulder press, a deadlift, a barbell back squat,
// a bench press, plain "lift weights") are staged for the whole clip, solved per frame on the fall pass's body model.
//
// Why (audit 2026-12-23f, out/audit-1223f, out/gym/before): nothing put the body on the floor for an exercise. "do
// push-ups" played a standing forward bend with the arms hanging for 12 s; "do sit-ups" sat on the floor and never lay
// back or curled; "lift weights" raised both arms overhead once (a hooray) with nothing in the hands. The exercise
// staging (exercise.ts) only knows standing cycles (jacks, rope, squats, arm circles), and the fall / acro stagings
// only reach the floor from a fall or for a handstand / roll.
//
// Here each exercise is a timeline of body states (fall.ts Body: the pelvis placed and oriented, the trunk, planted /
// aimed legs, direction-pose arms or palms on world points) blended per frame and solved by fall.solveBody:
//   - push-up: down through a squat with the hands on the floor, the feet stepped back into a plank on the toes (the
//     hands under the shoulders, one straight line from the head to the heels); each rep pivots the rigid line about
//     the toes from the top (arms nearly locked) to the bottom (the chest ~9 cm off the floor, the elbows ~45 deg from
//     the body), ~1.6 s a rep; the feet step back in and the body stands up at the end. Knee push-ups pivot about the
//     knees with the shins raised.
//   - sit-up / crunch: down to sitting on the floor and onto the back, the knees bent and the feet flat, the hands
//     behind the head (or crossed on the chest); a sit-up curls the trunk to vertical (the chest flexes first, then the
//     hips), a crunch lifts the shoulder blades ~30 deg; up through sitting and a squat at the end.
//   - plank: the plank on the forearms (elbows under the shoulders), held with a small tremor and a slow sag / reset.
//   - burpee: squat with the hands down, the feet jumped back to a plank, a push-up, the feet jumped in, a jump with the
//     arms overhead.
//   - curls: dumbbells in both hands, the elbows pinned at the sides, the forearm flexing to ~140 deg (alternating or
//     both); press: dumbbells from the shoulders to an overhead lockout; deadlift: a barbell from the floor, a hip hinge
//     with a neutral back, the bar on a vertical line over mid-foot close to the shins, tall at lockout; barbell squat:
//     the bar on the upper back; bench: lying on a bench, the bar from the chest to over the shoulders.
//   - "lift weights": curls then a press. The lifting phase (concentric) is slower than the lowering, with a breath
//     between reps and a braced trunk.
// Numbers: typical exercise-technique values (push-up cadence 1.2-2 s a rep, chest within ~10 cm of the floor, the
// elbows 30-60 deg from the trunk; curl range ~0-140 deg); no mocap. Pure; browser-safe.
import { Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { DEG, FOOT_TOE, OFFSETS, eulerToQuat, fkFull, groundOffset, quatToEuler, type JointPose } from './skeleton.js';
import { ankleFrom } from './gait.js';
import { solveBody, surfaceClearance, type ArmDir, type ArmHand, type ArmP, type Body, type FallKey, type LegAim, type LegP, type LegPlant, type Mix } from './fall.js';

/** false = the old behaviour (the beats' picks; env HUMANOID_GYM=0). */
export const GYM_STAGING = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_GYM !== '0' };

export type GymKind = 'pushup' | 'situp' | 'crunch' | 'plank' | 'burpee' | 'curl' | 'press' | 'deadlift' | 'squat' | 'bench' | 'lift';
export interface GymSpec {
  kind: GymKind;
  /** The count the words name ("do 10 push-ups"). */
  count?: number;
  /** Knee push-ups. */
  knees?: boolean;
  /** Sit-ups / crunches: the hands crossed on the chest (else behind the head). */
  cross?: boolean;
  /** Curls: alternating arms (else both together). */
  alt?: boolean;
}

// ---------- words ----------
const NUM: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, 'a couple of': 2, 'a few': 3 };
const CNT = '(\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|a couple of|a few)';
// "push up" / "press up" (two words, no s) only as the exercise: "do / some / N / a push up", not "push up the price"
const PUSHUP_W = /\bpush-ups?\b|\bpushups?\b|\bpush ups\b|\bpress-ups?\b|\bpress ups\b|\b(?:do|does|doing|did|some|few|a|one|\d+|two|three|four|five|six|seven|eight|nine|ten|twenty|knee|kneeling|modified) (?:push|press) up\b(?! (?:the|a|an|my|your|his|her|their|its|our|prices?|rates?|costs?)\b)/;
const KNEE_W = /\bknee(?:ling)? push[- ]?ups?\b|\bpush[- ]?ups? (?:on|from) (?:the |your |his |her |their |my )?knees\b|\bmodified push[- ]?ups?\b/;
const SITUP_W = /\bsit[- ]ups\b|\bsit-up\b|\bsitups?\b/;
const CRUNCH_W = /\b(?:ab(?:dominal)?s? |stomach |bicycle )?crunches\b|\bab crunch\b|\bdo(?:es|ing)? (?:a |some )?crunch\b/;
const NOT_CRUNCH = /\bnumbers?\b|\bcrunch(?:es)? (?:the|some|on|into|through|of)\b|\bcrunch time\b/;
const PLANK_W = /\b(?:hold|holds|holding|held|do|does|doing|get|gets|getting|go|goes|into|in) (?:a |the |an |into a |into the )?(?:forearm |elbow |high |low |front )?plank\b|\bplanks?\b(?= (?:for|position|hold|pose)\b)|\bplanking\b|\b(?:forearm|elbow) plank\b/;
const NOT_PLANK = /\bwalk(?:s|ing|ed)? the plank\b|\bplank of (?:wood|timber)\b|\bwooden plank\b|\bplanks? (?:of|across|over|on the)\b/;
const BURPEE_W = /\bburpees?\b/;
const CURL_W = /\b(?:bicep|biceps|dumbbell|hammer|arm|barbell) curls?\b|\bcurl(?:s|ing)? (?:the |a |some |two |both |heavy )?(?:dumbbells?|weights?)\b/;
const PRESS_W = /\b(?:shoulder|overhead|military|dumbbell) press(?:es)?\b|\bpress(?:es|ing)? (?:the |a |some |two |both )?(?:dumbbells?|weights?) (?:overhead|up|above)\b/;
const BENCH_W = /\bbench[- ]?press\w*\b|\bbenchpress\w*/;
const DEADLIFT_W = /\bdead[- ]?lift(?:s|ing|ed)?\b/;
const SQUAT_W = /\b(?:barbell|back|weighted) squats?\b|\bsquat(?:s|ting)? (?:with )?(?:a |the )?(?:barbell|bar on)\b|\bsquats? with (?:a |the )?(?:barbell|bar|weights?)\b/;
const LIFT_W = /\blift(?:s|ing|ed)? (?:some |the |heavy |free |light )?weights\b|\bweight ?lift(?:ing|s|er)?\b|\bpump(?:s|ing)? iron\b|\blift(?:s|ing)? (?:a |the |some |two |heavy )?(?:dumbbells?|barbell|kettlebell)\b|\bwork(?:s|ing)? out with (?:the )?(?:weights|dumbbells)\b|\b(?:do|does|doing) (?:some )?(?:weights|weight training|dumbbell exercises)\b|\bweight training\b/;

/** The count the words name before the exercise's noun ("do 10 push-ups", "twenty sit-ups", "5 reps"). */
function countOf(s: string, noun: RegExp): number | undefined {
  const m = s.match(new RegExp(`\\b${CNT}\\s+(?:more\\s+|quick\\s+|slow\\s+|full\\s+|knee\\s+|bicep\\s+|biceps\\s+|dumbbell\\s+|barbell\\s+|shoulder\\s+|ab\\s+)?(?:${noun.source.replace(/\\b/g, '')})`)) ?? s.match(new RegExp(`\\b${CNT}\\s+(?:reps|repetitions|times)\\b`));
  if (!m) return undefined;
  const n = /^\d+$/.test(m[1]) ? Number(m[1]) : NUM[m[1]];
  return n ? Math.max(1, Math.min(30, n)) : undefined;
}

/** The floor exercise / lift a prompt names, or undefined (look-alikes: "push up the price", "a weight off my shoulders", "lift someone's spirits"). */
export function gymOf(text: string): GymSpec | undefined {
  const s = (text ?? '').toLowerCase();
  const c = (noun: RegExp) => { const n = countOf(s, noun); return n ? { count: n } : {}; };
  if (BURPEE_W.test(s)) return { kind: 'burpee', ...c(/burpees?/) };
  if (PUSHUP_W.test(s)) return { kind: 'pushup', ...c(/push[- ]?ups?|pushups?|press[- ]ups?/), ...(KNEE_W.test(s) ? { knees: true } : {}) };
  if (SITUP_W.test(s)) return { kind: 'situp', ...c(/sit[- ]?ups?|situps?/), ...(/\bcross\w*|\bon (?:the|your|his|her|their) chest\b/.test(s) ? { cross: true } : {}) };
  if (CRUNCH_W.test(s) && !NOT_CRUNCH.test(s)) return { kind: 'crunch', ...c(/(?:ab )?crunch(?:es)?/), ...(/\bcross\w*|\bon (?:the|your|his|her|their) chest\b/.test(s) ? { cross: true } : {}) };
  if (PLANK_W.test(s) && !NOT_PLANK.test(s)) return { kind: 'plank' };
  if (BENCH_W.test(s)) return { kind: 'bench', ...c(/bench[- ]?press(?:es)?|reps/) };
  if (DEADLIFT_W.test(s)) return { kind: 'deadlift', ...c(/dead[- ]?lifts?/) };
  if (SQUAT_W.test(s)) return { kind: 'squat', ...c(/squats?/) };
  if (CURL_W.test(s)) return { kind: 'curl', ...c(/curls?/), ...(/\balternat\w*|\bone arm at a time\b|\beach arm\b/.test(s) ? { alt: true } : {}) };
  if (PRESS_W.test(s)) return { kind: 'press', ...c(/(?:shoulder |overhead )?press(?:es)?/) };
  if (LIFT_W.test(s)) return { kind: 'lift' };
  return undefined;
}

interface BeatLike { beatIndex: number; timing?: { moveMs?: number; holdMs?: number }; tempo?: string }
interface PlanLike { beats: { index: number; phrase: string }[]; script?: { beats: { action: string }[] } }
export interface GymBeat { beatIndex: number; budgetMs?: number }
export interface GymRun { spec: GymSpec; beats: GymBeat[]; tempo?: string }

/** The gym run: every beat of the clip (the prompt names the exercise; it is the whole clip, as a hop / swim). */
export function gymRunOf(d: { prompt: string; plan: PlanLike; beats: readonly BeatLike[] }): GymRun | undefined {
  if (!GYM_STAGING.on || !d.plan || !d.beats.length) return undefined;
  const spec0 = gymOf(d.prompt);
  if (!spec0) return undefined;
  let spec = spec0;
  // curls: alternating when the script says so ("alternates arms")
  if (spec.kind === 'curl' && !spec.alt) {
    const words = [...(d.plan.script?.beats.map((b) => b.action) ?? []), ...d.plan.beats.map((b) => b.phrase)].join(' ; ').toLowerCase();
    if (/\balternat\w*/.test(words)) spec = { ...spec, alt: true };
  }
  const budget = (b: BeatLike) => (b.timing && (b.timing.moveMs !== undefined || b.timing.holdMs !== undefined) ? (b.timing.moveMs ?? 0) + (b.timing.holdMs ?? 0) : undefined);
  const beats = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  return { spec, beats: beats.map((b) => ({ beatIndex: b.beatIndex, budgetMs: budget(b) })), tempo: beats[0].tempo };
}

/** Parts the staging drives on a beat of its run (self-correct keeps them): all of them. */
export function gymParts(): ('head' | 'spine' | 'left_arm' | 'right_arm' | 'legs')[] {
  return ['head', 'spine', 'left_arm', 'right_arm', 'legs'];
}

// ---------- numbers ----------
/** Push-up: a rep (ms; down, up), the chest's clearance at the bottom (m), the arm nearly locked at the top (shoulder to palm, m), the hands' half width (m), the elbows' swivel (deg; ~45 deg from the body). */
export const PUSHUP = { down: 850, up: 750, pause: 120, chest: 0.09, reach: 0.585, half: 0.25, ahead: -0.07, out: 0.45, tilt: 14, swivel: 40, swivelTop: -20, hands: 0.42, count: [6, 7] as const } as const;
/** Sit-up / crunch: a rep (ms; up, down), the trunk's curl at the top (deg from the floor). */
export const SITUP = { up: 900, down: 800, top: 96, crunch: 38, pause: 120, chestCurl: 40, crunchUp: 700, crunchDown: 650, count: [5, 6] as const, crunchCount: [6, 8] as const } as const;
/** Plank: the hold (ms), the tremor (Hz, m). */
export const PLANK = { hold: [7000, 8500] as const, tremorHz: 7.5, tremor: 0.003, shoulderY: 0.315, inward: 0.04, fore: 0.3, swivel: 0, sag: 0.018 } as const;
/** Burpee (ms): squat down, kick back, the push-up, jump in, jump (flight). */
export const BURPEE = { squat: 520, kick: 420, push: 1100, jumpIn: 420, rise: 520, flight: 340, land: 300, count: [3, 4] as const } as const;
/** Lifts (ms): the lifting (concentric) and lowering phases, the pause / breath between reps. */
export const LIFT = { curlUp: 1150, curlDown: 950, curlTop: 140, curlLow: 8, curlHigh: 140, supinate: 75, pressUp: 1300, pressDown: 1050, deadUp: 1500, deadDown: 1250, squatDown: 1300, squatUp: 1500, benchDown: 1150, benchUp: 1350, breath: 450 } as const;
const TEMPO_K: Record<string, number> = { snappy: 0.9, normal: 1, slow: 1.15 };

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const FRAME_MS = 1000 / 30;
const HAND_Y = 0.012;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x);
const ss = (x: number) => { const u = clamp01(x); return u * u * (3 - 2 * u); };
const sx = (s: 'l' | 'r') => (s === 'l' ? 1 : -1);
const rng = (seed: number) => { let a = (seed >>> 0) || 1; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
type Dir = [number, number, number];
const cloneB = (b: Body): Body => JSON.parse(JSON.stringify(b)) as Body;
const slerpE = (a: Euler, b: Euler, x: number): Euler => quatToEuler(eulerToQuat(a).slerp(eulerToQuat(b), x));
const LD = (p: Dir, q: Dir, w: number): Dir => [lerp(p[0], q[0], w), lerp(p[1], q[1], w), lerp(p[2], q[2], w)];
const REST_ARM: ArmDir = { kind: 'dir', upper: [0.13, -1, -0.02], fore: [0.1, -1, 0.14] };

// ---------- the context ----------
interface Ctx {
  rest: JointPose;
  /** Standing feet (flat-foot ankle points) and the standing hips height. */
  feet: { l: { x: number; z: number }; r: { x: number; z: number } };
  px: number; pz: number; hyStand: number;
}
function ctxOf(rest: JointPose): Ctx {
  const g = groundOffset(rest, { x: 0, y: 0, z: 0, yaw: 0 });
  const f = fkFull(rest, { x: 0, y: g, z: 0, yaw: 0 });
  return { rest, feet: { l: { x: f.pos.l_ankle.x, z: f.pos.l_ankle.z }, r: { x: f.pos.r_ankle.x, z: f.pos.r_ankle.z } }, px: f.pos.hips.x, pz: f.pos.hips.z, hyStand: f.pos.hips.y };
}

/** Standing on the rest feet, the arms hanging. */
function standBody(C: Ctx, feet = C.feet): Body {
  const dx = C.px - (C.feet.l.x + C.feet.r.x) / 2, dz = C.pz - (C.feet.l.z + C.feet.r.z) / 2;
  return {
    px: (feet.l.x + feet.r.x) / 2 + dx, pz: (feet.l.z + feet.r.z) / 2 + dz, hy: C.hyStand, yaw: 0,
    pelvis: [0, 0, 0], spine: [0, 0, 0], chest: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0],
    legs: { l: { kind: 'plant', x: feet.l.x, z: feet.l.z, pitch: 0 }, r: { kind: 'plant', x: feet.r.x, z: feet.r.z, pitch: 0 } },
    arms: { l: REST_ARM, r: REST_ARM }, ground: 'lift',
  };
}

/** Arms out of the way (straight out to the sides in the chest frame) for the trunk's geometry. */
const AWAY: ArmDir = { kind: 'dir', upper: [1, 0, 0], fore: [1, 0, 0] };
/** Frame of a body with the arms out of the way (the trunk / legs only) for geometry. */
const fkOf = (B: Body, rest: JointPose) => { const Q = cloneB(B); Q.arms = { l: AWAY, r: AWAY }; const fr = solveBody(Q, rest); return { fr, f: fkFull(fr.joints, fr.root) }; };
/** A palm on the floor at (x, z), the fingers forward (turned out by `out`), the heel of the hand down and the fingers tipped up `tilt` deg (a palm can't lie quite flat with the forearm upright: the wrist extends <= 80 deg). */
const palmDown = (s: 'l' | 'r', x: number, z: number, swivel: number, out = 0.12, tilt = 0): ArmHand => {
  const t = tilt * DEG;
  return { kind: 'hand', point: [x, HAND_Y, z], fingers: [sx(s) * out, Math.sin(t), Math.cos(t)], palm: [0, -Math.cos(t), -Math.sin(t) * 0.9], swivel };
};

// ---------- the plank ----------
/** Leg length (hip joint to ankle) kept in the plank (a hair short of straight: the knees never lock past). */
const PLANK_LEG = 0.814;
/**
 * The plank on the toes at body-line angle th (deg over the floor), the toe tips at z = zt (feet ±fx): the pelvis on
 * the line from the ankles, the trunk straight along it, the head in line (looking a little ahead). Knees: the pivot is
 * the knees (on the floor at z = zt), the shins raised behind. Arms: none (filled in by the caller).
 */
function plankBody(C: Ctx, th: number, zt: number, opts: { knees?: boolean; fx?: number } = {}): Body {
  const B = standBody(C);
  const fx = opts.fx ?? 0.1;
  B.pelvis = [90 - th, 0, 0]; B.spine = [0, 0, 0]; B.chest = [0, 0, 0];
  B.neck = [-12, 0, 0]; B.head = [-4, 0, 0];
  const r = th * DEG;
  const up = V(0, Math.sin(r), Math.cos(r));
  // the hip joints' offset from the hips joint at this pelvis orientation
  const q = eulerToQuat(B.pelvis);
  const hipOff = V(0, -0.05, 0).applyQuaternion(q);
  if (opts.knees) {
    // the knee on the floor (its surface: 5.5 cm), the thigh along the line, the shin raised ~50 deg behind
    const knee = V(0, 0.055, zt);
    const hip = knee.clone().addScaledVector(up, 0.42);
    const hips = hip.clone().sub(hipOff);
    B.px = 0; B.pz = hips.z; B.hy = hips.y;
    const sh = 52 * DEG;
    const leg = (s: 'l' | 'r'): LegAim => {
      const kx = sx(s) * 0.1;
      const k: Dir = [kx, knee.y - hips.y, knee.z - hips.z];
      const a: Dir = [kx * 0.9, k[1] + 0.4 * Math.sin(sh), k[2] - 0.4 * Math.cos(sh)];
      return { kind: 'aim', knee: k, ankle: a, point: 30 };
    };
    B.legs = { l: leg('l'), r: leg('r') };
  } else {
    // the feet on their toes, the soles ~square to the shins
    const pitch = 90 - th - 8;
    const flatZ = zt - FOOT_TOE[2];
    const ank = (s: 'l' | 'r') => ankleFrom({ x: sx(s) * fx, z: flatZ, yaw: 0 }, pitch).pos;
    const a = ank('l').add(ank('r')).multiplyScalar(0.5);
    const hip = a.clone().addScaledVector(up, PLANK_LEG);
    const hips = hip.clone().sub(hipOff);
    B.px = 0; B.pz = hips.z; B.hy = hips.y;
    B.legs = { l: { kind: 'plant', x: fx, z: flatZ, pitch }, r: { kind: 'plant', x: -fx, z: flatZ, pitch } };
  }
  B.ground = 'lift';
  return B;
}

/**
 * solveBody, then (a lifted body) back down where only the hands pushed it up: a palm can't lie quite flat with the
 * forearm upright (the wrist extends <= 80 deg), and a fingertip a centimetre into the floor beats the whole body
 * floating off its toes.
 */
export function solveG(B: Body, rest: JointPose, mix?: Mix, ground: 'touch' | 'lift' = B.ground) {
  const fr = solveBody(B, rest, mix, ground);
  if (ground !== 'lift') return fr;
  const want = B.hy - OFFSETS.hips[1];
  if (fr.root.y <= want + 1e-4) return fr;
  const c = surfaceClearance(fkFull(fr.joints, fr.root), (p) => p === 'hand' || p === 'arm').min;
  if (c > 1e-4) fr.root.y -= Math.min(c, fr.root.y - want);
  return fr;
}

/** The shoulders' world points of a body (its trunk solved; the arms as they are). */
function shouldersOf(B: Body, rest: JointPose): { l: Vector3; r: Vector3 } {
  const { f } = fkOf(B, rest);
  return { l: f.pos.l_shoulder.clone(), r: f.pos.r_shoulder.clone() };
}

/** The trunk's lowest surface point over the floor (m) for a body (the chest at the bottom of a push-up). */
function trunkClear(B: Body, rest: JointPose): number {
  const { f } = fkOf(B, rest);
  return surfaceClearance(f, (p) => p !== 'trunk').min;
}

/** Bisection on a monotone function of the angle: the th in [a, b] with f(th) = target. */
function bisect(f: (th: number) => number, target: number, a: number, b: number): number {
  let lo = a, hi = b;
  const inc = f(b) > f(a);
  for (let i = 0; i < 30; i++) {
    const m = (lo + hi) / 2;
    if ((f(m) < target) === inc) lo = m; else hi = m;
  }
  return (lo + hi) / 2;
}

export interface PlankGeom {
  /** Body-line angles (deg): the top (arms nearly locked), the bottom (the chest ~9 cm off the floor). */
  top: number; bottom: number;
  /** The toes' z (m) and the palms' world points. */
  zt: number; hands: { l: Dir; r: Dir };
  knees: boolean;
  /** The arm swivel at the bottom (deg): the one that sends the elbows up and back, ~45 deg out from the body. */
  swBottom: number;
}

/** The elbow's direction at the bottom of a push-up (from the shoulder, run frame, the head at +z): back toward the feet, out ~45 deg, up over the shoulder. */
const ELBOW_BOTTOM = V(0.62, 0.45, -0.62).normalize();

/** The push-up's geometry for the toes at zt: the hands under the shoulders (at mid-depth), the top and bottom angles. */
function plankGeom(C: Ctx, zt: number, knees: boolean): PlankGeom {
  const rest = C.rest;
  const at = (th: number) => plankBody(C, th, zt, { knees });
  // the bottom: the chest PUSHUP.chest off the floor; the hands beside the shoulders there, a little wide of them
  const bottom = bisect((th) => trunkClear(at(th), rest), PUSHUP.chest, 0, 40);
  const s = shouldersOf(at(bottom), rest);
  const hands = { l: [s.l.x + PUSHUP.half - 0.185, HAND_Y, s.l.z + PUSHUP.ahead] as Dir, r: [s.r.x - PUSHUP.half + 0.185, HAND_Y, s.r.z + PUSHUP.ahead] as Dir };
  // the top: the arms nearly locked (shoulder to palm PUSHUP.reach)
  const reach = (th: number) => { const q = shouldersOf(at(th), rest); return q.l.distanceTo(V(...hands.l)); };
  const top = bisect(reach, PUSHUP.reach, bottom, 45);
  // the bottom swivel: searched for the elbow nearest ELBOW_BOTTOM, the palm on its spot
  let swBottom: number = PUSHUP.swivel, best = Infinity;
  for (let sw = -60; sw <= 100; sw += 5) {
    const B = plankBody(C, bottom, zt, { knees });
    B.arms = { l: palmDown('l', hands.l[0], hands.l[2], sw, PUSHUP.out, PUSHUP.tilt), r: palmDown('r', hands.r[0], hands.r[2], sw, PUSHUP.out, PUSHUP.tilt) };
    const fr = solveG(B, rest), f = fkFull(fr.joints, fr.root);
    const e = f.pos.l_elbow.clone().sub(f.pos.l_shoulder).normalize();
    const cost = e.angleTo(ELBOW_BOTTOM) + 4 * f.pos.l_wrist.clone().setY(0).distanceTo(V(hands.l[0], 0, hands.l[2]));
    if (cost < best) { best = cost; swBottom = sw; }
  }
  return { top, bottom, zt, hands, knees, swBottom };
}

/** The plank at angle th with the palms on the geometry's hands (elbows ~45 deg out). */
function pushBody(C: Ctx, G: PlankGeom, th: number): Body {
  const B = plankBody(C, th, G.zt, { knees: G.knees });
  // the elbow swings from behind the straight arm (the top) out to ~45 deg from the body (the bottom)
  const depth = clamp01((G.top - th) / Math.max(1e-3, G.top - G.bottom));
  const sw = lerp(PUSHUP.swivelTop, G.swBottom, ss(depth));
  B.arms = { l: palmDown('l', G.hands.l[0], G.hands.l[2], sw, PUSHUP.out, PUSHUP.tilt), r: palmDown('r', G.hands.r[0], G.hands.r[2], sw, PUSHUP.out, PUSHUP.tilt) };
  return B;
}
const shiftG = (G: PlankGeom, dz: number): PlankGeom => ({ ...G, zt: G.zt + dz, hands: { l: [G.hands.l[0], G.hands.l[1], G.hands.l[2] + dz], r: [G.hands.r[0], G.hands.r[1], G.hands.r[2] + dz] } });

/** The forearm plank: the elbows on the floor under the shoulders, the forearms forward, the palms down; body-line angle th. */
export interface ForearmGeom { th: number; zt: number; hands: { l: Dir; r: Dir } }
function forearmGeom(C: Ctx, zt: number): ForearmGeom {
  const at = (th: number) => plankBody(C, th, zt);
  const shY = (th: number) => { const q = shouldersOf(at(th), C.rest); return (q.l.y + q.r.y) / 2; };
  const th = bisect(shY, PLANK.shoulderY, 0, 30);
  const q = shouldersOf(at(th), C.rest);
  return { th, zt, hands: { l: [q.l.x - PLANK.inward, HAND_Y + 0.004, q.l.z + PLANK.fore] as Dir, r: [q.r.x + PLANK.inward, HAND_Y + 0.004, q.r.z + PLANK.fore] as Dir } };
}
function forearmBody(C: Ctx, F: ForearmGeom, th = F.th): Body {
  const B = plankBody(C, th, F.zt);
  const h = (s: 'l' | 'r'): ArmHand => ({ kind: 'hand', point: [...F.hands[s]], fingers: [-sx(s) * 0.3, 0, 1], palm: [0, -1, 0], swivel: PLANK.swivel });
  B.arms = { l: h('l'), r: h('r') };
  B.neck = [-6, 0, 0]; B.head = [-2, 0, 0];
  return B;
}

/** Squatting down with the palms on the floor at the hands (the way into / out of a plank, a burpee's squat). */
function crouchBody(C: Ctx, hands: { l: Dir; r: Dir }): Body {
  const B = standBody(C);
  B.hy = CROUCH.hy; B.pz += CROUCH.back;
  B.pelvis = [CROUCH.pelvis, 0, 0]; B.spine = [CROUCH.spine, 0, 0]; B.chest = [CROUCH.chest, 0, 0];
  B.neck = [-28, 0, 0]; B.head = [-6, 0, 0];
  for (const s of ['l', 'r'] as const) (B.legs[s] as LegPlant).pitch = 0;
  B.arms = { l: palmDown('l', hands.l[0], hands.l[2], 15, 0.3, 6), r: palmDown('r', hands.r[0], hands.r[2], 15, 0.3, 6) };
  return B;
}
/** The crouch: hips height, back of the standing pelvis, trunk pitch (pelvis / spine / chest, deg). */
export const CROUCH = { hy: 0.43, back: -0.08, pelvis: 50, spine: 16, chest: 10 } as const;

// ---------- the timeline ----------
interface Pose { B: Body; mix?: Mix; ground?: 'touch' | 'lift'; /** The arms set from the body's own solved frame (the hands on the head, a bar on the back): solved twice. */ post?: (f: ReturnType<typeof fkFull>) => { l: ArmP; r: ArmP } }
type At = (u: number, t: number) => Pose;
type Ease = (u: number) => number;
const win = (a: number, b: number, f: Ease = ss): Ease => (u) => f(clamp01((u - a) / (b - a)));
interface TweenOpts { trunk?: Ease; hy?: Ease; head?: Ease; legs?: { l?: Ease; r?: Ease }; arms?: { l?: Ease; r?: Ease }; arc?: number; /** both feet off the floor this high (a hop back / in) */ hop?: number; /** blend the arms' solved joints, not their palm targets (a hand moving far, its palm turning over) */ armsJoint?: boolean }

/** A blend of two bodies (fall.ts's segment blend: plants / aims / palms lerped, a moving foot / palm lifted on its way). */
function tween(A: Body, B: Body, o: TweenOpts = {}): At {
  return (u) => {
    const w = (o.trunk ?? ss)(u);
    const Q = cloneB(B);
    Q.px = lerp(A.px, B.px, w); Q.pz = lerp(A.pz, B.pz, w); Q.yaw = lerp(A.yaw, B.yaw, w);
    Q.hy = lerp(A.hy, B.hy, (o.hy ?? o.trunk ?? ss)(u));
    Q.pelvis = slerpE(A.pelvis, B.pelvis, w); Q.spine = slerpE(A.spine, B.spine, w); Q.chest = slerpE(A.chest, B.chest, w);
    const wh = (o.head ?? o.trunk ?? ss)(u);
    Q.neck = slerpE(A.neck, B.neck, wh); Q.head = slerpE(A.head, B.head, wh);
    const mix: Mix = { legs: { l: [A.legs.l, B.legs.l, 1], r: [A.legs.r, B.legs.r, 1] }, arms: { l: [A.arms.l, B.arms.l, 1], r: [A.arms.r, B.arms.r, 1] } };
    const hop = o.hop ? o.hop * Math.sin(Math.PI * clamp01(u)) : 0;
    if (hop) Q.hy += hop;
    for (const s of ['l', 'r'] as const) {
      const wl = (o.legs?.[s] ?? o.trunk ?? ss)(u);
      const a = A.legs[s], b = B.legs[s];
      if (a.kind === 'plant' && b.kind === 'plant') {
        const moved = Math.hypot(a.x - b.x, a.z - b.z) > 0.02;
        mix.legs[s] = [{ kind: 'plant', x: lerp(a.x, b.x, wl), z: lerp(a.z, b.z, wl), pitch: lerp(a.pitch, b.pitch, wl), lift: lerp(a.lift ?? 0, b.lift ?? 0, wl) + hop + (moved && !hop ? (o.arc ?? 0.05) * Math.sin(Math.PI * wl) : 0), yaw: lerp(a.yaw ?? A.yaw, b.yaw ?? B.yaw, wl) }, b, 0];
      } else if (a.kind === 'aim' && b.kind === 'aim') {
        mix.legs[s] = [{ kind: 'aim', knee: LD(a.knee, b.knee, wl), ankle: LD(a.ankle, b.ankle, wl), point: lerp(a.point, b.point, wl) }, b, 0];
      } else mix.legs[s] = [a, b, wl];
      const wa = (o.arms?.[s] ?? o.trunk ?? ss)(u);
      const p = A.arms[s], q = B.arms[s];
      if (p.kind === 'hand' && q.kind === 'hand' && !o.armsJoint) {
        const moved = Math.hypot(p.point[0] - q.point[0], p.point[2] - q.point[2]) > 0.03;
        const pt = LD(p.point, q.point, wa);
        if (moved) {
          // a palm moving on the floor lifts on its way and goes out round the body
          const bump = Math.sin(Math.PI * wa);
          pt[1] += 0.07 * bump; pt[0] += sx(s) * 0.05 * bump;
        }
        mix.arms[s] = [{ kind: 'hand', point: pt, fingers: LD(p.fingers, q.fingers, wa), palm: LD(p.palm, q.palm, wa), swivel: lerp(p.swivel ?? 10, q.swivel ?? 10, wa) }, q, 0];
      } else mix.arms[s] = [p, q, wa];
    }
    return { B: Q, mix, ground: B.ground };
  };
}
const still = (B: Body): At => () => ({ B });

interface Seg { t0: number; dur: number; at: At }
class Timeline {
  segs: Seg[] = [];
  t = 0;
  cur: Body;
  constructor(B: Body) { this.cur = B; }
  /** Adds a segment; `end` = the body it ends on (the next tween's start). */
  add(dur: number, at: At, end?: Body): number {
    const d = Math.max(FRAME_MS, Math.round(dur));
    this.segs.push({ t0: this.t, dur: d, at });
    this.t += d;
    if (end) this.cur = end;
    return this.t;
  }
  to(dur: number, B: Body, o: TweenOpts = {}): number { return this.add(dur, tween(this.cur, B, o), B); }
  hold(dur: number, f?: (t: number) => Body): number { const B = this.cur; return dur >= FRAME_MS ? this.add(dur, f ? (_u, t) => ({ B: f(t) }) : still(B)) : this.t; }
}

// ---------- the props ----------
export interface GymHeld { object: 'dumbbell' | 'barbell'; kind: 'dumbbell' | 'barbell'; side: 'l' | 'r'; t0: number; t1: number; racked?: boolean }
/** A rep (ms from the run's start): its start, its turning point (the bottom of a push-up, the top of a curl), its end; `side` = the curling arm. */
export interface GymRep { t0: number; mid: number; t1: number; side?: 'l' | 'r' }

interface Plan {
  tl: Timeline;
  reps: GymRep[];
  /** On the floor / on a bench (no grounding, sliding or balance check). */
  floor: [number, number][];
  /** Both feet off the floor (a burpee's jump, the hops back and in). */
  air: [number, number][];
  held: GymHeld[];
  seat?: { kind: 'bench'; x: number; z: number; yaw: number; h: number };
  /** The run starts in its first pose (lying on the bench): no blend from the standing pose. */
  startsDown?: boolean;
  /** The barbell's centre path (the deadlift, for the metrics): the bar's world height in the hands. */
  bar?: { x: number; z: number };
  /** A barbell off the floor in the hands (ms): its mass counts in the balance point (ratio x the body's). */
  load?: { t0: number; t1: number; ratio: number };
  /** Moving down to / up from the bar (no balance check: a controlled descent, as the judge's low-hips skip). */
  dyn?: [number, number][];
}

/** Rep duration that fits n reps plus `fixed` ms of the rest into the clip (<= 14.6 s), between lo and hi. */
const fitRep = (n: number, fixed: number, want: number, lo: number): number => Math.max(Math.min(lo, want), Math.min(want, (GYM_MAX_MS - fixed) / Math.max(1, n)));
/** The longest staged clip (ms; the judge's limit is 15 s). */
export const GYM_MAX_MS = 14000;



interface Opts { seed: number; tk: number; budget: number }

// ---------- push-ups ----------
function pushupPlan(C: Ctx, sp: GymSpec, o: Opts): Plan {
  const knees = !!sp.knees;
  const G0 = plankGeom(C, 0, knees);
  const G = shiftG(G0, PUSHUP.hands - G0.hands.l[2]);
  const stand = standBody(C), crouch = crouchBody(C, G.hands), top = pushBody(C, G, G.top);
  const tl = new Timeline(stand);
  const n = sp.count ?? PUSHUP.count[o.seed % 2];
  // a long exact count (10 at the fastest 1.2 s a rep): the getting down and up quicker, down to 0.72x
  const base = 800 + 1050 + 1050 + 800;
  const q = Math.min(1, Math.max(0.72, (GYM_MAX_MS - n * 1200 - 440) / (base * o.tk)));
  const T = { down: 800 * o.tk * q, back: 1050 * o.tk * q, settle: 220, in: 1050 * o.tk * q, up: 800 * o.tk * q };
  const rep = fitRep(n, T.down + T.back + T.in + T.up + 2 * T.settle, (PUSHUP.down + PUSHUP.pause + PUSHUP.up) * o.tk, 1200);
  tl.to(T.down, crouch, { arms: { l: win(0.2, 1), r: win(0.25, 1) }, head: win(0, 0.8) });
  const f0 = tl.t - T.down * 0.3;
  tl.to(T.back, top, knees ? { legs: { l: win(0, 0.7), r: win(0.3, 1) } } : { legs: { r: win(0, 0.62), l: win(0.38, 1) }, arc: 0.07 });
  tl.hold(T.settle);
  const reps = pushReps(C, G, tl, n, rep);
  tl.hold(T.settle);
  tl.to(T.in, crouch, knees ? { legs: { l: win(0, 0.7), r: win(0.3, 1) } } : { legs: { l: win(0, 0.6), r: win(0.4, 1) }, arc: 0.07 });
  const f1 = tl.t + T.up * 0.3;
  tl.to(T.up, stand, { arms: { l: win(0, 0.6), r: win(0, 0.65) }, head: win(0.2, 1) });
  return { tl, reps, floor: [[f0, f1]], air: [], held: [] };
}

/** n push-up reps from the top: lowering (ease in-out), a beat at the bottom, pressing up; a breath at the top. */
function pushReps(C: Ctx, G: PlankGeom, tl: Timeline, n: number, rep: number): GymRep[] {
  const reps: GymRep[] = [];
  const dn = PUSHUP.down / (PUSHUP.down + PUSHUP.pause + PUSHUP.up), pa = PUSHUP.pause / (PUSHUP.down + PUSHUP.pause + PUSHUP.up);
  const top = pushBody(C, G, G.top);
  for (let i = 0; i < n; i++) {
    const t0 = tl.t;
    tl.add(rep, (u) => {
      const th = u < dn ? lerp(G.top, G.bottom, ss(u / dn)) : u < dn + pa ? G.bottom : lerp(G.bottom, G.top, ss((u - dn - pa) / (1 - dn - pa)));
      const B = pushBody(C, G, th);
      // the head stays in line, a little lift of the eyes at the bottom
      const d = clamp01((G.top - th) / (G.top - G.bottom));
      B.neck = [-12 - 6 * d, 0, 0];
      return { B };
    }, top);
    reps.push({ t0, mid: Math.round(t0 + rep * (dn + pa / 2)), t1: tl.t });
  }
  return reps;
}

// ---------- the forearm plank ----------
function plankPlan(C: Ctx, _sp: GymSpec, o: Opts): Plan {
  const G0 = plankGeom(C, 0, false);
  const dz = PUSHUP.hands - G0.hands.l[2];
  const G = shiftG(G0, dz), F = forearmGeom(C, G.zt);
  const stand = standBody(C), crouch = crouchBody(C, G.hands), top = pushBody(C, G, G.top), fa = forearmBody(C, F);
  const tl = new Timeline(stand);
  const T = { down: 800 * o.tk, back: 900 * o.tk, drop: 1200 * o.tk, rise: 1100 * o.tk, in: 900 * o.tk, up: 800 * o.tk };
  const fixed = T.down + T.back + T.drop + T.rise + T.in + T.up + 400;
  const hold = Math.max(4000, Math.min(PLANK.hold[0] + (o.seed % 3) * 600, GYM_MAX_MS - fixed));
  tl.to(T.down, crouch, { arms: { l: win(0.2, 1), r: win(0.25, 1) }, head: win(0, 0.8) });
  const f0 = tl.t - T.down * 0.3;
  tl.to(T.back, top, { legs: { r: win(0, 0.6), l: win(0.4, 1) }, arc: 0.07 });
  tl.hold(200);
  // down onto one forearm, then the other
  tl.to(T.drop, fa, { arms: { l: win(0, 0.55), r: win(0.4, 1) } });
  const r = rng(o.seed * 31 + 7);
  const ph = [r() * 6, r() * 6, r() * 6];
  const h0 = tl.t;
  const reps: GymRep[] = [{ t0: h0, mid: h0 + hold / 2, t1: h0 + hold }];
  tl.hold(hold, (t) => {
    const B = cloneB(fa);
    const tt = (t - h0) / 1000;
    // the tremor of working muscles (~7.5 Hz, a few mm), a slow sag of the hips and a reset, a breath
    const tr = PLANK.tremor * (Math.sin(2 * Math.PI * PLANK.tremorHz * tt + ph[0]) + 0.6 * Math.sin(2 * Math.PI * PLANK.tremorHz * 1.37 * tt + ph[1]));
    const cyc = (tt % 3.4) / 3.4;
    const sag = PLANK.sag * (cyc < 0.8 ? ss(cyc / 0.8) : 1 - ss((cyc - 0.8) / 0.2)) * Math.min(1, tt / 1.5);
    B.hy += tr - sag;
    B.pelvis = [B.pelvis[0] - sag * 90, 0, 0];
    B.chest = [B.chest[0] + sag * 60 - 0.8 * Math.sin(2 * Math.PI * tt / 3.1 + ph[2]), 0, 0];
    B.neck = [B.neck[0] + 1.5 * Math.sin(2 * Math.PI * PLANK.tremorHz * 0.9 * tt + ph[2]), 0, 0];
    return B;
  });
  tl.to(T.rise, top, { arms: { r: win(0, 0.55), l: win(0.4, 1) } });
  tl.hold(200);
  tl.to(T.in, crouch, { legs: { l: win(0, 0.6), r: win(0.4, 1) }, arc: 0.07 });
  const f1 = tl.t + T.up * 0.3;
  tl.to(T.up, stand, { arms: { l: win(0, 0.6), r: win(0, 0.65) }, head: win(0.2, 1) });
  return { tl, reps, floor: [[f0, f1]], air: [], held: [] };
}

// ---------- burpees ----------
const OVERHEAD: ArmDir = { kind: 'dir', upper: [0.28, 0.96, 0.06], fore: [0.22, 0.97, 0.08], wrist: [0, 0, 0] };
function burpeePlan(C: Ctx, sp: GymSpec, o: Opts): Plan {
  const G0 = plankGeom(C, 0, false);
  const G = shiftG(G0, BURPEE_HANDS - G0.hands.l[2]);
  const stand = standBody(C), crouch = crouchBody(C, G.hands), top = pushBody(C, G, G.top);
  const reach = cloneB(stand);
  for (const s of ['l', 'r'] as const) (reach.legs[s] as LegPlant).pitch = 28;
  reach.hy += 0.035; reach.arms = { l: OVERHEAD, r: OVERHEAD }; reach.neck = [-8, 0, 0];
  const land = cloneB(stand);
  land.hy -= 0.07; land.pz -= 0.04; land.pelvis = [14, 0, 0]; land.spine = [4, 0, 0];
  const halfUp: ArmDir = { kind: 'dir', upper: [0.3, -0.55, 0.78], fore: [0.2, -0.35, 0.92] };
  land.arms = { l: halfUp, r: halfUp };
  const tl = new Timeline(stand);
  const one = BURPEE.squat + BURPEE.kick + BURPEE.push + BURPEE.jumpIn + BURPEE.rise + BURPEE.flight + BURPEE.land;
  const n = sp.count ?? BURPEE.count[o.seed % 2];
  const k = Math.min(o.tk, (GYM_MAX_MS - 700) / (n * one));
  const reps: GymRep[] = [];
  const air: [number, number][] = [];
  const floor: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const t0 = tl.t;
    tl.to(BURPEE.squat * k, crouch, { arms: { l: win(0.05, 0.85), r: win(0.05, 0.9) }, head: win(0, 0.7) });
    const f0 = tl.t - BURPEE.squat * k * 0.3;
    // the feet jumped back together into the plank
    const a0 = tl.t;
    tl.to(BURPEE.kick * k, top, { hop: 0.05, trunk: (u) => 0.5 - 0.5 * Math.cos(Math.PI * u) });
    air.push([a0 + BURPEE.kick * k * 0.15, tl.t - BURPEE.kick * k * 0.15]);
    const pr = pushReps(C, G, tl, 1, BURPEE.push * k)[0];
    const a1 = tl.t;
    tl.to(BURPEE.jumpIn * k, crouch, { hop: 0.05 });
    air.push([a1 + BURPEE.jumpIn * k * 0.15, tl.t - BURPEE.jumpIn * k * 0.15]);
    floor.push([f0, tl.t + BURPEE.rise * k * 0.4]);
    tl.to(BURPEE.rise * k, reach, { arms: { l: win(0, 1), r: win(0, 1) }, hy: win(0, 1, (u) => Math.pow(u, 1.4)) });
    // the jump: a ballistic flight, the arms overhead
    const fl = BURPEE.flight * k, apex = (9.81 * (fl / 1000) ** 2) / 8;
    const a2 = tl.t;
    tl.add(fl, (u) => {
      const B = cloneB(reach);
      const h = 4 * apex * u * (1 - u);
      B.hy += h;
      for (const s of ['l', 'r'] as const) { const L = B.legs[s] as LegPlant; L.lift = h; L.pitch = lerp(28, 18, Math.sin(Math.PI * u)); }
      return { B };
    }, reach);
    air.push([a2, tl.t]);
    tl.to(BURPEE.land * k, i === n - 1 ? stand : land, { trunk: (u) => 1 - (1 - u) * (1 - u), arms: { l: win(0, 1), r: win(0, 1) } });
    reps.push({ t0, mid: pr.mid, t1: tl.t });
  }
  tl.to(650, stand, { arms: { l: win(0, 0.8), r: win(0, 0.8) } });
  return { tl, reps, floor, air, held: [] };
}
const BURPEE_HANDS = 0.36;

// ---------- sit-ups / crunches ----------
/** The lying pelvis' distance behind the feet (m): the knees bent ~100 deg, the feet flat. */
const LIE_BACK = 0.52;
/** Sets a body's height so its pelvis / back / head rest on a surface at height h (its lowest point there). */
function restOn(C: Ctx, B: Body, h = 0, parts: SurfaceP[] = ['pelvis', 'trunk', 'head']): Body {
  const { fr, f } = fkOf(B, C.rest);
  const c = surfaceClearance(f, (p) => !parts.includes(p)).min;
  const Q = cloneB(B);
  // (from the solved height: a planted leg that can't reach brings the pelvis down first)
  Q.hy = fr.root.y + OFFSETS.hips[1] - (c - h);
  return Q;
}
type SurfaceP = 'pelvis' | 'trunk' | 'head' | 'arm' | 'hand' | 'leg' | 'knee' | 'foot';
function squatLow(C: Ctx): Body {
  const B = standBody(C);
  B.hy = 0.5; B.pz += -0.1; B.pelvis = [26, 0, 0]; B.spine = [14, 0, 0]; B.chest = [8, 0, 0]; B.neck = [-14, 0, 0];
  const fw: ArmDir = { kind: 'dir', upper: [0.2, -0.1, 1], fore: [0.12, 0, 1] };
  B.arms = { l: fw, r: fw };
  return B;
}
function sitFloor(C: Ctx, lean = -28): Body {
  const B = standBody(C);
  B.pz = (C.feet.l.z + C.feet.r.z) / 2 - LIE_BACK; B.pelvis = [lean, 0, 0]; B.spine = [6, 0, 0]; B.chest = [4, 0, 0]; B.neck = [8, 0, 0];
  const h = (s: 'l' | 'r'): ArmHand => ({ kind: 'hand', point: [sx(s) * 0.26, HAND_Y, B.pz - 0.2], fingers: [sx(s) * 0.4, 0, -1], palm: [0, -1, 0], swivel: -10 });
  B.arms = { l: h('l'), r: h('r') };
  return restOn(C, B);
}
/** Lying on the back, the knees bent and the feet flat, the trunk curled up phi deg (sit-up: the chest first, then the hips; a crunch only the chest). */
/** The upper arm out to the side, the forearm up toward the head (chest frame, left convention). */
const GOALPOST: ArmDir = { kind: 'dir', upper: [1, -0.15, 0.25], fore: [0.25, 0.95, 0.2] };
function curlBody(C: Ctx, phi: number, arms: ArmP = REST_ARM): Body {
  const B = standBody(C);
  B.pz = (C.feet.l.z + C.feet.r.z) / 2 - LIE_BACK;
  const up = Math.min(phi, SITUP.chestCurl);
  const hip = Math.max(0, phi - SITUP.chestCurl);
  B.pelvis = [-86 + hip, 0, 0]; B.spine = [up * 0.45, 0, 0]; B.chest = [up * 0.55, 0, 0];
  B.neck = [6 + 16 * ss(phi / 25) - 8 * ss((phi - 60) / 28), 0, 0]; B.head = [4 * ss(phi / 25), 0, 0];
  B.arms = { l: arms, r: arms };
  return restOn(C, B);
}
/** The hands behind the head (palms on the back of the skull, the elbows out) or crossed on the chest (palms on the opposite shoulders), from a solved frame. */
function handsOn(f: ReturnType<typeof fkFull>, cross: boolean): { l: ArmHand; r: ArmHand } {
  const P = (j: JointName, x: number, y: number, z: number) => V(x, y, z).applyQuaternion(f.rot[j]).add(f.pos[j]);
  const D = (j: JointName, x: number, y: number, z: number) => V(x, y, z).applyQuaternion(f.rot[j]);
  const h = (s: 'l' | 'r'): ArmHand => {
    if (cross) {
      const o = s === 'l' ? 'r' : 'l';
      const p = P('chest', -sx(s) * 0.11, 0.17, 0.1);
      void o;
      const fing = D('chest', -sx(s) * 0.6, 0.6, 0.2), palm = D('chest', 0, 0, -1);
      return { kind: 'hand', point: [p.x, p.y, p.z], fingers: [fing.x, fing.y, fing.z], palm: [palm.x, palm.y, palm.z], swivel: 20 };
    }
    const p = P('head', sx(s) * 0.07, 0.085, -0.085);
    const fing = D('head', -sx(s) * 0.85, 0.45, 0), palm = D('head', -sx(s) * 0.2, 0, 1);
    return { kind: 'hand', point: [p.x, p.y, p.z], fingers: [fing.x, fing.y, fing.z], palm: [palm.x, palm.y, palm.z], swivel: -35 };
  };
  return { l: h('l'), r: h('r') };
}
/** A body with its hands solved onto the head / the chest at its own frame (a static end pose). */
function withHands(C: Ctx, B: Body, cross: boolean): Body {
  const { f } = fkOf(B, C.rest);
  const Q = cloneB(B);
  Q.arms = handsOn(f, cross);
  return Q;
}

function situpPlan(C: Ctx, sp: GymSpec, o: Opts): Plan {
  const crunch = sp.kind === 'crunch';
  const cross = !!sp.cross;
  const top = crunch ? SITUP.crunch : SITUP.top;
  const stand = standBody(C), squat = squatLow(C), sit = sitFloor(C), lie = withHands(C, curlBody(C, 0), cross);
  const tl = new Timeline(stand);
  const T = { squat: 650 * o.tk, sit: 750 * o.tk, lie: 800 * o.tk, hands: 800, rock: 850 * o.tk, up: 700 * o.tk };
  const per = crunch ? SITUP.crunchUp + SITUP.crunchDown + SITUP.pause : SITUP.up + SITUP.down + SITUP.pause;
  const n = sp.count ?? (crunch ? SITUP.crunchCount[o.seed % 2] : SITUP.count[o.seed % 2]);
  const fixed = T.squat + T.sit + T.lie + 2 * T.hands + T.rock + T.up + 500 + (crunch ? 700 : 0);
  const rep = fitRep(n, fixed, per * o.tk, crunch ? 900 : 1100);
  tl.to(T.squat, squat, { arms: { l: win(0, 0.7), r: win(0, 0.7) } });
  const f0 = tl.t;
  tl.to(T.sit, sit, { trunk: win(0, 1, (u) => u * u * (3 - 2 * u)), hy: win(0, 1, (u) => 1 - (1 - u) ** 1.6), arms: { l: win(0, 0.6), r: win(0, 0.65) } });
  // lie back with the arms along the body, then the hands up to the head (their targets are the lying head's)
  tl.to(T.lie, curlBody(C, 0), { arms: { l: win(0, 0.8), r: win(0, 0.8) } });
  // through a goalpost (the upper arms out to the sides, the forearms toward the head): the hands come up round the
  // shoulders, never through the body or the elbows' twist
  const goal = curlBody(C, 0, GOALPOST);
  tl.to(T.hands * 0.55, goal, { arms: { l: win(0, 1), r: win(0.08, 1) } });
  tl.to(T.hands * 0.45, lie);
  const reps: GymRep[] = [];
  const up = (crunch ? SITUP.crunchUp : SITUP.up) / per, pa = SITUP.pause / per;
  for (let i = 0; i < n; i++) {
    const t0 = tl.t;
    const last = i === n - 1 && !crunch;
    tl.add(rep, (u) => {
      // the curl up (slow to start: the chest lifts first), a beat at the top, down under control; a breath out on the way up
      const phi = u < up ? top * ss(u / up) : u < up + pa || last ? top : top * (1 - ss((u - up - pa) / (1 - up - pa)));
      const B = curlBody(C, phi);
      return { B, post: (f) => handsOn(f, cross) };
    }, lie);
    reps.push({ t0, mid: Math.round(t0 + rep * (up + pa / 2)), t1: tl.t });
  }
  // up: sitting, the hands to the floor beside the hips, rocked forward over the feet into a squat, stand
  const sitUp = withHands(C, curlBody(C, top), cross);
  if (!crunch) tl.cur = sitUp;
  else tl.to(700, sitUp);
  tl.to(300, curlBody(C, top, GOALPOST));
  const sitHands = sitFloor(C, -6);
  for (const s of ['l', 'r'] as const) { const a = sitHands.arms[s] as ArmHand; a.point = [sx(s) * 0.3, HAND_Y, sitHands.pz + 0.02]; a.fingers = [sx(s) * 0.3, 0, 1]; a.swivel = 10; }
  sitHands.spine = [16, 0, 0]; sitHands.chest = [12, 0, 0]; sitHands.neck = [-6, 0, 0];
  tl.to(T.hands, restOn(C, sitHands), { arms: { l: win(0, 1), r: win(0.1, 1) }, armsJoint: true });
  const f1 = tl.t + T.rock * 0.6;
  tl.to(T.rock, squat, { hy: win(0.15, 1), trunk: win(0, 0.85), arms: { l: win(0.35, 1), r: win(0.35, 1) } });
  tl.to(T.up, stand, { arms: { l: win(0, 0.8), r: win(0, 0.8) } });
  return { tl, reps, floor: [[f0, f1]], air: [], held: [] };
}

// ---------- lifting ----------
/** The grip's centre (a dumbbell's handle / the bar through the fist) from the palm: along the fingers and off the palm (m). */
export const GRIP = { fingers: 0.015, off: 0.025 } as const;
function turnDir(a: Dir, b: Dir, u: number): Dir {
  const x = V(...a).normalize(), y = V(...b).normalize();
  const ang = x.angleTo(y);
  if (ang < 1e-4) return [y.x, y.y, y.z];
  let axis = new Vector3().crossVectors(x, y);
  if (axis.lengthSq() < 1e-8) axis = V(1, 0, 0);
  const r = x.applyAxisAngle(axis.normalize(), ang * u);
  return [r.x, r.y, r.z];
}
const armMix = (p: ArmDir, q: ArmDir, u: number): ArmDir => ({ kind: 'dir', upper: turnDir(p.upper, q.upper, u), fore: turnDir(p.fore, q.fore, u), wrist: slerpE(p.wrist ?? [0, 0, 0], q.wrist ?? [0, 0, 0], u) });
/** A curling arm (left convention, chest frame): the elbow pinned at the side (drifting ~8 deg forward at the top), the elbow flexed phi deg, the palm turned up (supinated). */
function curlArm(phi: number): ArmDir {
  const k = ss(phi / 140);
  const up = V(0.1, -1, 0.03 + 0.14 * k).normalize();
  const a = Math.atan2(up.z, -up.y) + phi * DEG;
  return { kind: 'dir', upper: [up.x, up.y, up.z], fore: [0.07, -Math.cos(a), Math.sin(a)], wrist: [-6 * k, LIFT.supinate, 0] };
}
/** The dumbbells racked at the shoulders (the press's start) and locked out overhead. */
const RACK: ArmDir = { kind: 'dir', upper: [0.94, -0.16, 0.3], fore: [0.05, 1, 0.08], wrist: [0, -10, 0] };
const LOCKOUT: ArmDir = { kind: 'dir', upper: [0.2, 0.975, 0.08], fore: [0.12, 0.99, 0.07], wrist: [0, -10, 0] };
const HOLD_DB: ArmDir = { kind: 'dir', upper: [0.12, -1, 0.03], fore: [0.08, -1, 0.12], wrist: [0, 0, 0] };
/** Standing braced with the load: the knees soft, the chest up. */
function liftStand(C: Ctx): Body {
  const B = standBody(C);
  B.hy -= 0.008; B.chest = [-2, 0, 0]; B.neck = [-2, 0, 0];
  B.arms = { l: HOLD_DB, r: HOLD_DB };
  return B;
}
/** The brace / breath of a lift at phase w of the concentric (0..1): the trunk set a little back, the chest up, the head up; a breath before the rep. */
function braced(B: Body, effort: number, breath: number): Body {
  const Q = cloneB(B);
  Q.pelvis = [Q.pelvis[0] - 2.5 * effort, 0, 0];
  Q.chest = [Q.chest[0] - 2 * effort - 2.2 * breath, 0, 0];
  Q.neck = [Q.neck[0] - 3 * effort, 0, 0];
  Q.hy -= 0.006 * effort;
  return Q;
}
/** The concentric's speed profile: a slow start off the bottom, a sticking point, then the finish. */
const grind = (u: number) => { const x = clamp01(u); return ss(x) * 0.85 + 0.15 * x - 0.05 * Math.sin(2 * Math.PI * x) * (1 - x); };

function curlReps(C: Ctx, tl: Timeline, n: number, alt: boolean, k: number, base: Body): GymRep[] {
  const reps: GymRep[] = [];
  const up = LIFT.curlUp * k, top = LIFT.curlTop, dn = LIFT.curlDown * k, br = alt ? 180 : LIFT.breath * k;
  const per = up + top + dn + br;
  for (let i = 0; i < n; i++) {
    const side: 'l' | 'r' | undefined = alt ? (i % 2 ? 'r' : 'l') : undefined;
    const t0 = tl.t;
    tl.add(per, (_u, t) => {
      const x = t - t0;
      const phi = x < up ? lerp(LIFT.curlLow, LIFT.curlHigh, grind(x / up)) : x < up + top ? LIFT.curlHigh : x < up + top + dn ? lerp(LIFT.curlHigh, LIFT.curlLow, ss((x - up - top) / dn)) : LIFT.curlLow;
      const eff = x < up + top ? Math.sin(Math.PI * clamp01(x / (up + top))) : 0;
      const breath = x >= up + top + dn ? Math.sin(Math.PI * clamp01((x - up - top - dn) / br)) : 0;
      const B = braced(base, eff, breath);
      const a = curlArm(phi), rest = curlArm(LIFT.curlLow);
      B.arms = side ? { l: side === 'l' ? a : rest, r: side === 'r' ? a : rest } : { l: a, r: a };
      return { B };
    });
    reps.push({ t0, mid: Math.round(t0 + up + top / 2), t1: tl.t, ...(side ? { side } : {}) });
  }
  return reps;
}
function pressReps(C: Ctx, tl: Timeline, n: number, k: number, base: Body): GymRep[] {
  const reps: GymRep[] = [];
  const up = LIFT.pressUp * k, top = 160, dn = LIFT.pressDown * k, br = LIFT.breath * k;
  for (let i = 0; i < n; i++) {
    const t0 = tl.t;
    tl.add(up + top + dn + br, (_u, t) => {
      const x = t - t0;
      const w = x < up ? grind(x / up) : x < up + top ? 1 : x < up + top + dn ? 1 - ss((x - up - top) / dn) : 0;
      const eff = x < up + top ? Math.sin(Math.PI * clamp01(x / (up + top))) : 0;
      const breath = x >= up + top + dn ? Math.sin(Math.PI * clamp01((x - up - top - dn) / br)) : 0;
      const B = braced(base, eff, breath);
      // pressing up the trunk leans back less: the head comes through
      B.pelvis = [B.pelvis[0] + 1.5 * eff, 0, 0];
      B.neck = [B.neck[0] + 4 * w, 0, 0];
      const a = armMix(RACK, LOCKOUT, w);
      B.arms = { l: a, r: a };
      return { B };
    });
    reps.push({ t0, mid: Math.round(t0 + up + top / 2), t1: tl.t });
  }
  return reps;
}

function dumbbellPlan(C: Ctx, sp: GymSpec, o: Opts): Plan {
  const stand = standBody(C), hold = liftStand(C);
  const tl = new Timeline(stand);
  const held: GymHeld[] = (['l', 'r'] as const).map((s) => ({ object: 'dumbbell', kind: 'dumbbell', side: s, t0: 0, t1: -1 }));
  tl.to(600, hold);
  let reps: GymRep[] = [];
  const curlPer = LIFT.curlUp + LIFT.curlTop + LIFT.curlDown, pressPer = LIFT.pressUp + 160 + LIFT.pressDown + LIFT.breath;
  const curlHold = cloneB(hold); curlHold.arms = { l: curlArm(LIFT.curlLow), r: curlArm(LIFT.curlLow) };
  const rack = cloneB(hold); rack.arms = { l: RACK, r: RACK };
  if (sp.kind === 'curl') {
    const alt = !!sp.alt;
    const n = sp.count ?? (alt ? 6 : 4);
    const per = curlPer + (alt ? 180 : LIFT.breath);
    const k = Math.min(o.tk, (GYM_MAX_MS - 1700) / (n * per));
    tl.to(500, curlHold);
    reps = curlReps(C, tl, n, alt, k, curlHold);
    tl.to(600, stand, { arms: { l: win(0, 1), r: win(0.05, 1) } });
  } else if (sp.kind === 'press') {
    const n = sp.count ?? 4;
    const k = Math.min(o.tk, (GYM_MAX_MS - 2600) / (n * pressPer));
    tl.to(950 * Math.min(1, k + 0.1), rack, { trunk: win(0, 1, grind) });
    reps = pressReps(C, tl, n, k, rack);
    tl.to(950, stand, { arms: { l: win(0, 1), r: win(0, 1) } });
  } else {
    // plain "lift weights": curls (both arms), then a shoulder press
    const nc = 3, np = 2;
    const k = Math.min(o.tk, (GYM_MAX_MS - 3200) / (nc * (curlPer + LIFT.breath) + np * pressPer));
    tl.to(450, curlHold);
    reps = curlReps(C, tl, nc, false, k, curlHold);
    tl.to(900, rack, { trunk: win(0, 1, grind) });
    reps = reps.concat(pressReps(C, tl, np, k, rack));
    tl.to(900, stand, { arms: { l: win(0, 1), r: win(0, 1) } });
  }
  return { tl, reps, floor: [], air: [], held };
}

// ---------- the deadlift ----------
/** The bar's line (m ahead of the ankles: over mid-foot), its height on the floor (the plates' radius), the grip's half width. */
export const DEAD = { z: 0.07, floor: 0.225, half: 0.23, shin: 0.07, thigh: 0.085, alpha0: 58, load: 0.8, count: [3, 4] as const } as const;
interface DeadPose { h: number; B: Body }
/** The deadlift's bodies over the bar's height: the hip hinge (neutral back), the arms hanging straight to the bar, the shins clear of it. */
function deadTable(C: Ctx): { poses: DeadPose[]; hTop: number; zBar: number } {
  const rest = C.rest;
  const zBar = (C.feet.l.z + C.feet.r.z) / 2 + DEAD.z;
  const ARM = 0.578;
  const hinge = (alpha: number): Body => {
    const B = liftStand(C);
    B.pelvis = [alpha, 0, 0]; B.spine = [6 * Math.min(1, alpha / 40), 0, 0]; B.chest = [4 * Math.min(1, alpha / 40), 0, 0];
    B.neck = [-0.3 * alpha, 0, 0]; B.head = [-0.08 * alpha, 0, 0];
    return B;
  };
  const shOff = (alpha: number) => { const B = hinge(alpha); B.px = 0; B.pz = 0; B.hy = C.hyStand; const q = shouldersOf(B, rest); return q.l.clone().add(q.r).multiplyScalar(0.5).sub(V(0, C.hyStand, 0)); };
  const grip = (h: number) => V(0, h + 0.02, zBar - 0.028);
  const place = (h: number, alpha: number): Body => {
    const B = hinge(alpha);
    const g = grip(h);
    const zs = zBar + 0.03;
    const dx = 0.045;
    const ys = g.y + Math.sqrt(Math.max(0, ARM * ARM - (zs - g.z) ** 2 - dx * dx));
    const o = shOff(alpha);
    B.px = 0; B.pz = zs - o.z; B.hy = ys - o.y;
    return B;
  };
  const clear = (B: Body, h: number): number => {
    const { f } = fkOf(B, rest);
    const d2 = (p: Vector3, a: Vector3, b: Vector3) => { const ab = V(0, b.y - a.y, b.z - a.z), ap = V(0, p.y - a.y, p.z - a.z); const t = clamp01(ap.dot(ab) / Math.max(1e-9, ab.lengthSq())); return ap.sub(ab.multiplyScalar(t)).length(); };
    const bar = V(0, h, zBar);
    let m = Infinity;
    for (const s of ['l', 'r'] as const) {
      m = Math.min(m, d2(bar, f.pos[`${s}_knee`], f.pos[`${s}_ankle`]) - DEAD.shin, d2(bar, f.pos[`${s}_hip`], f.pos[`${s}_knee`]) - DEAD.thigh);
      // the planted foot stays put (a hip / knee past its range moves the ankle in the anatomy projection)
      const L = B.legs[s] as LegPlant;
      const a = ankleFrom({ x: L.x, z: L.z, yaw: L.yaw ?? 0 }, L.pitch).pos;
      if (a.distanceTo(f.pos[`${s}_ankle`]) > 0.004) m = Math.min(m, -1);
    }
    return m;
  };
  // the top: standing tall, the arms hanging to the bar in front of the thighs
  const o0 = shOff(0);
  const ys0 = C.hyStand + o0.y;
  const hTop = ys0 - Math.sqrt(ARM * ARM - 0.058 ** 2 - 0.045 ** 2) - 0.02 - 0.004;
  const poses: DeadPose[] = [];
  const N = 24;
  const alphas: number[] = [];
  for (let i = 0; i <= N; i++) {
    const h = lerp(DEAD.floor, hTop, i / N);
    const pref = DEAD.alpha0 * (1 - ss(Math.pow(i / N, 1.25)));
    // the hinge nearest the preferred one with the bar clear of the shins / thighs, the feet where they are planted
    // (past the hip's range - the hamstrings cap it with straight knees - the projection would move them) and the hips
    // under standing height
    let best = pref, bestCost = Infinity;
    for (let a = 20; a <= 85; a += 1) {
      const B = place(h, a);
      const c = clear(B, h);
      const cost = Math.abs(a - pref) + (B.hy > C.hyStand - 0.002 ? 1000 : 0) + (c < 0 ? 500 - 100 * Math.max(-1, c) : 0);
      if (cost < bestCost) { bestCost = cost; best = a; }
    }
    alphas.push(i === N ? 0 : best);
  }
  // a smooth hinge over the lift
  const sm = alphas.map((a, i) => (i === 0 || i === N ? a : (alphas[i - 1] + 2 * a + alphas[i + 1]) / 4));
  for (let i = 0; i <= N; i++) poses.push({ h: lerp(DEAD.floor, hTop, i / N), B: place(lerp(DEAD.floor, hTop, i / N), sm[i]) });
  // the hips never above standing; ends exact
  for (const p of poses) if (p.B.hy > C.hyStand) p.B.hy = C.hyStand;
  return { poses, hTop, zBar };
}
function deadAt(C: Ctx, D: ReturnType<typeof deadTable>, h: number): Body {
  const P = D.poses;
  const x = clamp01((h - P[0].h) / (P[P.length - 1].h - P[0].h)) * (P.length - 1);
  const i = Math.min(P.length - 2, Math.floor(x)), u = x - i;
  const A = P[i].B, B = P[i + 1].B;
  const Q = cloneB(A);
  Q.px = lerp(A.px, B.px, u); Q.pz = lerp(A.pz, B.pz, u); Q.hy = lerp(A.hy, B.hy, u);
  Q.pelvis = slerpE(A.pelvis, B.pelvis, u); Q.spine = slerpE(A.spine, B.spine, u); Q.chest = slerpE(A.chest, B.chest, u); Q.neck = slerpE(A.neck, B.neck, u); Q.head = slerpE(A.head, B.head, u);
  const hand = (s: 'l' | 'r'): ArmHand => ({ kind: 'hand', point: [sx(s) * DEAD.half, h + 0.02, D.zBar - 0.028], fingers: [0, -0.35, 1], palm: [0, -0.15, -1], swivel: -30 });
  Q.arms = { l: hand('l'), r: hand('r') };
  return Q;
}
function deadliftPlan(C: Ctx, sp: GymSpec, o: Opts): Plan {
  const D = deadTable(C);
  const stand = standBody(C);
  const bottom = deadAt(C, D, DEAD.floor);
  const tl = new Timeline(stand);
  const n = sp.count ?? DEAD.count[o.seed % 2];
  const per = LIFT.deadUp + 300 + LIFT.deadDown + 380;
  const k = Math.min(o.tk, (GYM_MAX_MS - 3400) / (n * per));
  tl.hold(300);
  const s0 = tl.t;
  // set up: hinge down to the bar, grip, a breath and the brace
  tl.to(1150, bottom, { arms: { l: win(0.3, 1), r: win(0.3, 1) }, trunk: win(0, 1) });
  const grasp = tl.t;
  tl.hold(450, (t) => { const B = cloneB(bottom); B.chest = [B.chest[0] - 2 * Math.sin(Math.PI * clamp01((t - grasp) / 450)), 0, 0]; return B; });
  const reps: GymRep[] = [];
  const up = LIFT.deadUp * k, lock = 300, dn = LIFT.deadDown * k, reset = 380 * k;
  for (let i = 0; i < n; i++) {
    const t0 = tl.t;
    tl.add(up + lock + dn + reset, (_u, t) => {
      const x = t - t0;
      const w = x < up ? grind(x / up) : x < up + lock ? 1 : x < up + lock + dn ? 1 - ss((x - up - lock) / dn) : 0;
      const B = deadAt(C, D, lerp(DEAD.floor, D.hTop, w));
      // at lockout the shoulders set back, the chest up
      const lk = x >= up - 120 && x < up + lock + 120 ? Math.sin(Math.PI * clamp01((x - up + 120) / (lock + 240))) : 0;
      B.chest = [B.chest[0] - 3 * lk, 0, 0];
      return { B };
    }, bottom);
    reps.push({ t0, mid: Math.round(t0 + up + lock / 2), t1: tl.t });
  }
  const release = tl.t;
  tl.to(1100, stand, { arms: { l: win(0, 0.7), r: win(0, 0.7) } });
  const dyn: [number, number][] = [[s0, grasp], [release, tl.t]];
  return { tl, reps, floor: [], air: [], held: [{ object: 'barbell', kind: 'barbell', side: 'l', t0: Math.round(grasp), t1: Math.round(release) }], bar: { x: 0, z: D.zBar }, load: { t0: grasp, t1: release, ratio: DEAD.load }, dyn };
}

// ---------- the barbell back squat ----------
/** The bar on the upper back (chest frame), the grip's half width (m). */
export const BACKBAR = { y: 0.215, z: -0.085, half: 0.43 } as const;
function backBarHands(f: ReturnType<typeof fkFull>, swivel = BACK_SWIVEL.v): { l: ArmHand; r: ArmHand } {
  const h = (s: 'l' | 'r'): ArmHand => {
    const bar = V(sx(s) * BACKBAR.half, BACKBAR.y, BACKBAR.z).applyQuaternion(f.rot.chest).add(f.pos.chest);
    const palm = V(0, -0.1, 1).normalize().applyQuaternion(f.rot.chest), fing = V(-sx(s) * 0.15, 1, 0.2).normalize().applyQuaternion(f.rot.chest);
    const p = bar.clone().addScaledVector(palm, -GRIP.off).addScaledVector(fing, -GRIP.fingers);
    return { kind: 'hand', point: [p.x, p.y, p.z], fingers: [fing.x, fing.y, fing.z], palm: [palm.x, palm.y, palm.z], swivel };
  };
  return { l: h('l'), r: h('r') };
}
/** The elbows' swivel under a back bar (deg): down and back under the bar (searched: the palm within ~4 cm of the bar's grip, the wrists at their limits). */
const BACK_SWIVEL = { v: -25 };
function squatBody(C: Ctx, d: number): Body {
  const B = standBody(C, { l: { x: C.feet.l.x + 0.07, z: C.feet.l.z }, r: { x: C.feet.r.x - 0.07, z: C.feet.r.z } });
  for (const s of ['l', 'r'] as const) (B.legs[s] as LegPlant).yaw = sx(s) * 12;
  const e = ss(d);
  B.hy = C.hyStand - 0.012 - 0.4 * e; B.pz += -0.17 * e;
  B.pelvis = [36 * e, 0, 0]; B.spine = [5 * e, 0, 0]; B.chest = [2 * e - 2, 0, 0]; B.neck = [-14 * e - 4, 0, 0];
  return B;
}
function squatPlan(C: Ctx, sp: GymSpec, o: Opts): Plan {
  const stand = standBody(C), s0 = squatBody(C, 0);
  const tl = new Timeline(stand);
  const n = sp.count ?? 3 + (o.seed % 2);
  const per = LIFT.squatDown + 120 + LIFT.squatUp + LIFT.breath;
  const k = Math.min(o.tk, (GYM_MAX_MS - 2600) / (n * per));
  const set = withPost(C, s0, (f) => backBarHands(f));
  // the hands up to the bar (taken from a rack: it shows once it sits on the upper back)
  tl.to(900, set, { legs: { l: win(0, 0.5), r: win(0.3, 0.8) }, arc: 0.05, arms: { l: win(0.1, 1), r: win(0.1, 1) } });
  const onBack = tl.t;
  const reps: GymRep[] = [];
  const dn = LIFT.squatDown * k, pa = 120, up = LIFT.squatUp * k, br = LIFT.breath * k;
  for (let i = 0; i < n; i++) {
    const t0 = tl.t;
    tl.add(dn + pa + up + br, (_u, t) => {
      const x = t - t0;
      const d = x < dn ? ss(x / dn) : x < dn + pa ? 1 : x < dn + pa + up ? 1 - grind((x - dn - pa) / up) : 0;
      const breath = x >= dn + pa + up ? Math.sin(Math.PI * clamp01((x - dn - pa - up) / br)) : 0;
      const B = squatBody(C, d);
      B.chest = [B.chest[0] - 2 * breath, 0, 0];
      return { B, post: (f) => backBarHands(f) };
    }, set);
    reps.push({ t0, mid: Math.round(t0 + dn + pa / 2), t1: tl.t });
  }
  tl.hold(400, () => set);
  // the bar off the back (racked) and the arms down
  const release = tl.t;
  tl.to(900, stand, { arms: { l: win(0, 0.9), r: win(0.05, 1) }, legs: { l: win(0.2, 0.7), r: win(0.5, 1) }, arc: 0.05 });
  return { tl, reps, floor: [], air: [], held: [{ object: 'barbell', kind: 'barbell', side: 'l', t0: Math.round(onBack), t1: Math.round(release), racked: true }] };
}
/** A static body with its arms set from its own solved frame. */
function withPost(C: Ctx, B: Body, post: (f: ReturnType<typeof fkFull>) => { l: ArmP; r: ArmP }): Body {
  const { f } = fkOf(B, C.rest);
  const Q = cloneB(B);
  Q.arms = post(f);
  return Q;
}

// ---------- the bench press ----------
/** The bench (chair.ts's bench, turned along the body): its top, its centre behind the hips; the grip's half width. */
export const BENCH = { h: 0.44, center: -0.33, half: 0.4, feetZ: 0.44, feetX: 0.29 } as const;
function benchBody(C: Ctx): Body {
  const B = standBody(C, { l: { x: BENCH.feetX, z: BENCH.feetZ }, r: { x: -BENCH.feetX, z: BENCH.feetZ } });
  B.px = 0; B.pz = 0;
  B.pelvis = [-86, 0, 0]; B.spine = [-3, 0, 0]; B.chest = [-5, 0, 0]; B.neck = [8, 0, 0]; B.head = [2, 0, 0];
  for (const s of ['l', 'r'] as const) (B.legs[s] as LegPlant).yaw = sx(s) * 14;
  return restOn(C, B, BENCH.h, ['pelvis', 'trunk', 'head']);
}
function benchPlan(C: Ctx, sp: GymSpec, o: Opts): Plan {
  const B0 = benchBody(C);
  const { f } = fkOf(B0, C.rest);
  const sh = f.pos.l_shoulder.clone().add(f.pos.r_shoulder).multiplyScalar(0.5);
  // the bar: over the shoulders at lockout, on the lower chest at the bottom
  const chestTop = (() => { const c = V(0, 0.03, 0.12).applyQuaternion(f.rot.chest).add(f.pos.chest); return c; })();
  const top = V(0, sh.y + 0.575, sh.z + 0.02), bot = V(0, chestTop.y + 0.05, chestTop.z);
  const bar = (w: number) => top.clone().lerp(bot, w);
  const at = (w: number): Body => {
    const B = cloneB(B0);
    const c = bar(w);
    const h = (s: 'l' | 'r'): ArmHand => {
      const palm = V(0, -0.25, 1).normalize(), fing = V(-sx(s) * 0.1, 1, 0.15).normalize();
      const p = c.clone().add(V(sx(s) * BENCH.half, 0, 0)).addScaledVector(palm, -GRIP.off).addScaledVector(fing, -GRIP.fingers);
      return { kind: 'hand', point: [p.x, p.y, p.z], fingers: [fing.x, fing.y, fing.z], palm: [palm.x, palm.y, palm.z], swivel: -50 + 40 * w };
    };
    B.arms = { l: h('l'), r: h('r') };
    return B;
  };
  const tl = new Timeline(at(0));
  const n = sp.count ?? 4;
  const per = LIFT.benchDown + 150 + LIFT.benchUp + LIFT.breath;
  const k = Math.min(o.tk, (GYM_MAX_MS - 1000) / (n * per));
  tl.hold(500, (t) => { const B = at(0); B.chest = [B.chest[0] - 2 * Math.sin(Math.PI * clamp01(t / 500)), 0, 0]; return B; });
  const reps: GymRep[] = [];
  const dn = LIFT.benchDown * k, pa = 150, up = LIFT.benchUp * k, br = LIFT.breath * k;
  for (let i = 0; i < n; i++) {
    const t0 = tl.t;
    tl.add(dn + pa + up + br, (_u, t) => {
      const x = t - t0;
      const w = x < dn ? ss(x / dn) : x < dn + pa ? 1 : x < dn + pa + up ? 1 - grind((x - dn - pa) / up) : 0;
      const breath = x >= dn + pa + up ? Math.sin(Math.PI * clamp01((x - dn - pa - up) / br)) : 0;
      const B = at(w);
      B.chest = [B.chest[0] - 2 * breath - 1.5 * (x >= dn + pa && x < dn + pa + up ? 1 : 0), 0, 0];
      return { B };
    }, at(0));
    reps.push({ t0, mid: Math.round(t0 + dn + pa / 2), t1: tl.t });
  }
  tl.hold(500);
  return { tl, reps, floor: [[0, tl.t + 1e6]], air: [], held: [{ object: 'barbell', kind: 'barbell', side: 'l', t0: 0, t1: -1 }], seat: { kind: 'bench', x: 0, z: BENCH.center, yaw: 90, h: BENCH.h }, startsDown: true };
}

// ---------- the routine ----------
export interface GymKey { tMs: number; joints: JointPose; root: { x: number; y: number; z: number; yaw: number }; beatIndex: number; kind: 'pose' | 'hold' }
export interface GymRoutine {
  keys: GymKey[];
  durationMs: number;
  reps: GymRep[];
  floor: [number, number][];
  air: [number, number][];
  held: GymHeld[];
  seat?: { kind: 'bench'; x: number; z: number; yaw: number; h: number };
  startsDown: boolean;
  bar?: { x: number; z: number };
  load?: { t0: number; t1: number; ratio: number };
  dyn: [number, number][];
  beatMs: Map<number, [number, number]>;
}
export interface GymInput { run: GymRun; from: JointPose; rest: JointPose; seed?: number }

/** Plans and solves the gym run's frames. Pure. */
export function gymRoutine(inp: GymInput): GymRoutine {
  const { run, rest } = inp;
  const seed = inp.seed ?? 0;
  const C = ctxOf(rest);
  const budget = run.beats.reduce((a, b) => a + (b.budgetMs ?? 0), 0);
  const o: Opts = { seed, tk: TEMPO_K[String(run.tempo ?? 'normal')] ?? 1, budget };
  const sp = run.spec;
  const P = sp.kind === 'pushup' ? pushupPlan(C, sp, o)
    : sp.kind === 'plank' ? plankPlan(C, sp, o)
    : sp.kind === 'burpee' ? burpeePlan(C, sp, o)
    : sp.kind === 'situp' || sp.kind === 'crunch' ? situpPlan(C, sp, o)
    : sp.kind === 'deadlift' ? deadliftPlan(C, sp, o)
    : sp.kind === 'squat' ? squatPlan(C, sp, o)
    : sp.kind === 'bench' ? benchPlan(C, sp, o)
    : dumbbellPlan(C, sp, o);
  const dur = P.tl.t;
  // beats: the reps shared out in order (the first beat also takes the way in, the last one the way out); fewer reps than
  // beats: the clip split evenly
  const beatMs = new Map<number, [number, number]>();
  const bs = run.beats, m = P.reps.length, k = bs.length;
  if (m >= k && k > 1) {
    bs.forEach((b, i) => {
      const a = i === 0 ? 0 : P.reps[Math.floor((i * m) / k)].t0;
      const e = i === k - 1 ? dur : P.reps[Math.floor(((i + 1) * m) / k)].t0;
      beatMs.set(b.beatIndex, [a, e]);
    });
  } else bs.forEach((b, i) => beatMs.set(b.beatIndex, [(dur * i) / k, (dur * (i + 1)) / k]));
  const beatAt = (t: number) => { for (const [bi, [a, b]] of beatMs) if (t >= a - 1e-6 && t <= b + 1e-6) return bi; return bs[bs.length - 1].beatIndex; };
  const UPPER: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
  const ALL = Object.keys(rest) as JointName[];
  const restG = groundOffset(rest, { x: 0, y: 0, z: 0, yaw: 0 });
  const keys: GymKey[] = [];
  const solveAt = (pose: Pose) => {
    if (!pose.post) return solveG(pose.B, rest, pose.mix, pose.ground ?? pose.B.ground);
    const { f } = fkOf(pose.B, rest);
    const Q = cloneB(pose.B);
    Q.arms = pose.post(f);
    return solveG(Q, rest, undefined, pose.ground ?? pose.B.ground);
  };
  if (P.startsDown) {
    const fr = solveAt(P.tl.segs[0].at(0, 0));
    keys.push({ tMs: 0, joints: fr.joints, root: { ...fr.root }, beatIndex: bs[0].beatIndex, kind: 'hold' });
  }
  for (const sg of P.tl.segs) {
    const n = Math.max(1, Math.round(sg.dur / FRAME_MS));
    for (let i = 1; i <= n; i++) {
      const u = i / n, tt = sg.t0 + sg.dur * u;
      const fr = solveAt(sg.at(u, tt));
      let j = fr.joints;
      const root = { ...fr.root };
      // standing runs: the first frames blend the upper body out of the run's start pose, the last ones into the rest pose
      if (!P.startsDown) {
        const wIn = tt < 300 ? ss(tt / 300) : 1, wOut = tt > dur - 260 ? ss((dur - tt) / 260) : 1;
        if (wIn < 1 || wOut < 1) {
          const j2 = { ...j } as JointPose;
          for (const nm of UPPER) j2[nm] = wIn < 1 ? slerpE(inp.from[nm], j[nm], wIn) : slerpE(rest[nm], j[nm], wOut);
          if (wOut < 1) for (const nm of ALL) if (!UPPER.includes(nm)) j2[nm] = slerpE(rest[nm], j[nm], wOut);
          j = j2;
          if (wOut < 1) root.y = lerp(restG, root.y, wOut);
        }
      }
      keys.push({ tMs: Math.round(tt), joints: j, root, beatIndex: beatAt(tt), kind: i === n ? 'pose' : 'hold' });
    }
  }
  for (const [bi, w] of beatMs) beatMs.set(bi, [Math.round(w[0]), Math.round(w[1])]);
  const R = (x: number) => Math.round(x);
  return {
    keys, durationMs: R(dur), reps: P.reps.map((r) => ({ ...r, t0: R(r.t0), mid: R(r.mid), t1: R(r.t1) })),
    floor: P.floor.map(([a, b]) => [R(Math.max(0, a)), R(Math.min(dur, b))] as [number, number]), air: P.air.map(([a, b]) => [R(a), R(b)] as [number, number]),
    held: P.held, ...(P.seat ? { seat: P.seat } : {}), startsDown: !!P.startsDown, ...(P.bar ? { bar: P.bar } : {}), ...(P.load ? { load: { t0: R(P.load.t0), t1: R(P.load.t1), ratio: P.load.ratio } } : {}), dyn: (P.dyn ?? []).map(([a, b]) => [R(a), R(b)] as [number, number]), beatMs,
  };
}
