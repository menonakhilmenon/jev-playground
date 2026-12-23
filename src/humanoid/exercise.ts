// Rhythmic exercise cycles on the spot (docs/exercise.md): jumping jacks / star jumps, jump rope, squats, arm circles.
//
// Before (audit 2026-12-23): "jumping jacks" was staged by the anchor card's pose-pair cycle (cycles.ts) on the pose
// path: the two key poses were held on the floor and blended, so the feet slid open and closed along the floor
// (~5.6 m of planted-foot slide per clip), both knees stayed bent ~44 deg (a lunge-ish crouch), one open arm was
// solved horizontal-forward, the 'hop' root added one 25 cm jump at the start and "ten" jacks played the card's 4.
// "jump rope" was one 50 cm tuck jump (jump_tuck legs + hop root); "do some squats" held one squat or played a
// retrieved CMU exercise take (jumping jacks + side twists); "arm circles" raised the arms out and held them.
//
// Here the beat's words name the exercise and the hold plays a parametric whole-body cycle (legcycle.ts plumbing:
// whole periods, both feet down at the start and end, the driven parts kept by self-correct):
//   jack    a small two-footed hop each half cycle (flight ~180 ms, apex ~4 cm), the feet land wide (ankles ~64 cm
//           apart, ~1.7x shoulder width) as the straight arms sweep up through the side plane until the hands
//           (nearly) meet overhead, then hop back together as the arms come down to the thighs; soft knees on each
//           landing; 1.25 jacks/s; the feet only move in the air
//   rope    small fast two-footed bounces (2.3 Hz, apex ~4 cm) on the balls of the feet, feet together, knees soft;
//           elbows in at the sides, hands out at hip height, the wrists circling once per bounce
//   squat   descend (hips back and down until the thighs are about parallel, knees out over the toes, heels down,
//           the trunk leaning ~40 deg) with the arms rising forward to shoulder height for balance, a short pause,
//           rise; 2.2 s per rep
//   circles both arms straight out to the sides drawing ~20 deg cones, forward circles then backward (half each)
//
// Pure; browser-safe.
import { Quaternion, Vector3 } from 'three';
import type { Euler, JointName } from './types.js';
import { leftArm, mirrorJoints } from './poses.js';
import { clampEuler, fkFull, type JointPose } from './skeleton.js';
import { solveLeg } from './gait.js';
import { projectFeasible } from './anatomy/feasible.js';

export type ExerciseKind = 'jack' | 'rope' | 'squat' | 'circles';

const JACK_RE = /\bjumping[- ]?jacks?\b|\bstar[- ]?jumps?\b|\bside[- ]straddle hops?\b/;
const ROPE_RE = /\bjump(?:s|ing|ed)?[- ](?:a |the )?rope\b|\bskip(?:s|ping|ped)?[- ](?:a |the )?rope\b|\brope[- ](?:jump|skip)\w*/;
// squats as an exercise: plural, a count, or up-and-down reps (a single "squats down to pick up" is a floor reach)
const SQUAT_RE = /\bsquats\b(?! (?:down|to|beside|next|by|low|and (?:picks?|grabs?|reach\w*|look\w*)))|\b(?:air|body ?weight|deep|bodyweight) squats?\b|\bsquat\w* (?:up and down|repeatedly|again and again|\w+ times|twice)\b/;
const CIRCLE_RE = /\barm circles?\b|\bcircl\w* (?:(?:the|your|his|her|their|both) )?arms?\b|\barms? (?:in|making|drawing|through|round in) (?:\w+ ){0,2}circles\b|\b(?:makes?|making|does|doing|draws?|drawing) (?:\w+ ){0,2}circles with (?:the |both |his |her |their |your )?arms\b/;
/** A beat that only finishes / stops the exercise ("lands the last jack", "stops and rests"): not a cycle. */
const END_RE = /\b(?:finish\w*|ends?|ending|stops?|stopping|settles?|settling|rests?|recover\w*|lands? (?:on|in|the)|returns?|relax\w*|catch\w* (?:the|a|his|her|their) breath)\b/;
/** A beat that only gets ready ("sets up to jump rope", "gets ready for jumping jacks"). */
const PREP_RE = /\b(?:sets? (?:a |an |the |his |her |their )?(?:\w+ ){0,2}(?:stance|position)|takes? (?:a |an |the )?(?:\w+ )?(?:stance|position)|sets? up|gets? (?:ready|set|into position)|prepar\w*|read(?:y|ies)|picks? up|grabs?|holds? (?:the|a) (?:rope|handles?)|takes? (?:the|a) rope|steps? into)\b/;
const REPS_RE = /\brepeat\w*|\bcontinu\w*|\btimes\b|\breps?\b|\bkeeps? (?:going|jumping|doing)\b/;
const PLURAL_RE = /\bjacks\b|\bjumps\b|\bsquats\b|\bcircles\b|\brepeat\w*|\bcontinu\w*|\bcycles?\b|\btimes\b|\breps?\b|\bkeeps?\b|\bin a (?:steady |even |quick )?rhythm\b/;

/** The exercise the words name (undefined = none). */
export function namedExercise(text: string): ExerciseKind | undefined {
  const t = text.toLowerCase();
  if (JACK_RE.test(t)) return 'jack';
  if (ROPE_RE.test(t) || (/\brope\b/.test(t) && JUMPY_RE.test(t))) return 'rope';
  if (CIRCLE_RE.test(t)) return 'circles';
  if (SQUAT_RE.test(t)) return 'squat';
  return undefined;
}

/** The exercise a beat's words refer to, by name or (under a prompt naming one) by its noun ("the tenth jack"). */
export function exerciseMentioned(text: string, prompt?: string): ExerciseKind | undefined {
  const own = namedExercise(text);
  if (own) return own;
  const p = prompt ? namedExercise(prompt) : undefined;
  const t = text.toLowerCase();
  if (p === 'jack' && /\bjacks?\b|\bstar\b/.test(t)) return p;
  if (p === 'rope' && /\brope\b/.test(t)) return p;
  if (p === 'squat' && /\bsquat/.test(t)) return p;
  if (p === 'circles' && /\bcircl/.test(t)) return p;
  return undefined;
}

/** Jumping words ("mimes turning a rope and jumps in place", "sets a light jumping rhythm"). */
const JUMPY_RE = /\b(?:jump|hop|bounc|skip)\w*/;

const SPLIT_DOWN_RE = /\b(?:lowers?|descends?|drops?|sinks?|bends?|goes down|squats? down)\b|\b(?:into|for) (?:the |a |an |his |her |their )?(?:\w+ )?squat\b/;
const SPLIT_UP_RE = /\b(?:rises?|rising|stands?|standing|comes? (?:back )?up|pushes? (?:back )?up|straightens?|returns?|settles?|finish\w*|relax\w*)\b/;
const SPLIT_LOW_LEGS = new Set(['squat', 'crouch']);
/**
 * Squats scripted one beat per half rep ("lowers into the first squat", "rises from the squat", ... "stands back up
 * and settles"; 1 in 3 UI runs of "do some squats"): the run of beats from the first descent, as
 * { first: beat position, reps, rest: the positions it replaces }. The pose path blended squat <-> stand / stand_wide
 * legs on the floor there (feet sliding ~3 m, heels up, a 54 cm deep crouch). Only under a prompt naming squats.
 */
export function splitSquatRuns(prompt: string, beats: { words: string; legs: string; root: string }[]): { first: number; reps: number; rest: number[] }[] {
  if (!prompt || namedExercise(prompt) !== 'squat') return [];
  const out: { first: number; reps: number; rest: number[] }[] = [];
  let i = 0;
  while (i < beats.length) {
    const b = beats[i];
    const t = b.words.toLowerCase();
    const down = b.root === 'stay' && SPLIT_LOW_LEGS.has(b.legs) && /\bsquat/.test(t) && SPLIT_DOWN_RE.test(t) && !exerciseKind(t, b.legs, b.root);
    if (!down) { i++; continue; }
    let j = i + 1, reps = 1;
    while (j < beats.length && beats[j].root === 'stay') {
      const w = beats[j].words.toLowerCase();
      const low = SPLIT_LOW_LEGS.has(beats[j].legs);
      if (exerciseKind(w, beats[j].legs, beats[j].root)) break;
      if (low && /\bsquat/.test(w) && SPLIT_DOWN_RE.test(w)) { reps++; j++; continue; }
      if (!low && SPLIT_UP_RE.test(w)) { j++; continue; }
      break;
    }
    if (j - i >= 2) out.push({ first: i, reps, rest: Array.from({ length: j - i - 1 }, (_, k) => i + 1 + k) });
    i = j;
  }
  return out;
}

/** Legs picks an exercise beat can start from / replace (not seated, kneeling or lying). */
const LEGS_NO = new Set(['sit', 'kneel_left', 'kneel_right', 'kneel', 'lie', 'lie_down']);

/**
 * The beat's exercise, from its own words (the prompt only when the beat's words are a bare "repeats the move" on a
 * one-exercise prompt). Roots that stay on the spot (stay / hop / jump). A beat that only finishes or stops the
 * exercise ("finishes on the open landing", "stops and rests") is not one.
 */
export function exerciseKind(text: string, legs: string, root: string, prompt?: string): ExerciseKind | undefined {
  if (!(root === 'stay' || root === 'hop' || root === 'jump')) return undefined;
  if (LEGS_NO.has(legs)) return undefined;
  const t = text.toLowerCase();
  let k = namedExercise(t);
  if (!k && prompt && /\b(?:repeat\w*|continu\w*|keeps? going|again|more)\b/.test(t)) k = namedExercise(prompt);
  // under a jumping exercise's prompt, a jumping beat is that exercise ("jumps in a light rhythm" under "jump rope")
  if (!k && prompt && JUMPY_RE.test(t)) { const p = namedExercise(prompt); if (p === 'rope' || p === 'jack') k = p; }
  if (!k) return undefined;
  // (an end beat that still names repetitions plays them; a set-up beat never: "sets a steady stance for squats")
  if (PREP_RE.test(t) && !exerciseCount(t) && !REPS_RE.test(t)) return undefined;
  if (END_RE.test(t) && !PLURAL_RE.test(t)) return undefined;
  return k;
}

const NUM: Record<string, number> = { one: 1, a: 1, two: 2, twice: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, couple: 2, few: 3, several: 4, some: 0 };
/** A repetition count the words give ("ten jumping jacks", "squats 5 times"), else undefined. */
export function exerciseCount(text: string): number | undefined {
  const t = text.toLowerCase();
  const m = t.match(/\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|a couple of|a few|several)\s+(?:(?:quick|slow|fast|steady|controlled|deep|full|big|small|more|continuous|rhythmic|easy|even|consecutive|crisp|clean|light|air|bodyweight|jumping[- ])\s*){0,3}(?:jacks?|jumps?|squats?|circles?|reps?|repetitions|times|bounces|hops|skips|cycles)\b/);
  if (!m) return /\btwice\b/.test(t) ? 2 : /\b(?:once more|again)\b/.test(t) && !/\bagain and again\b/.test(t) ? 1 : undefined;
  const w = m[1].replace(/^a (?:couple of|few)$/, (x) => (x.includes('couple') ? 'couple' : 'few'));
  const n = /^\d+$/.test(w) ? Number(w) : NUM[w];
  return n && n > 0 ? n : undefined;
}

/** Base period (ms) per kind, before the tempo factor: one jack (open + close), one rope bounce, one squat, one circle. */
export const EXERCISE_PERIOD: Record<ExerciseKind, number> = { jack: 800, rope: 440, squat: 2200, circles: 900 };
/** Default repetitions when the words give none (rope: ~4 s of bounces, circles: forward half then backward half). */
export const EXERCISE_REPS: Record<ExerciseKind, number> = { jack: 5, rope: 9, squat: 3, circles: 6 };
/** Most repetitions / longest hold one beat plays. */
export const EXERCISE_MAX_REPS = 20;
export const EXERCISE_MAX_MS = 9000;

// ---------- shape ----------
/** Jack: ankle half-spread (m) closed / open, toe-out (deg) closed / open, contact share of each half cycle. */
const JACK = { wClosed: 0.115, wOpen: 0.32, toeClosed: 4, toeOpen: 14, contact: 0.55, bend: 24, armLow: 9, armHigh: 190, elbowLow: 8, elbowHigh: 14, toePoint: 12 };
/** Rope: half-spread, contact share, knee bend at mid-contact, toe point in the air, heel lift on the floor (deg). */
const ROPE = { w: 0.11, contact: 0.55, bend: 18, toePoint: 14, heel: 8, wristR: 0.07 };
/** Squat: stance half-width, toe-out, pelvis drop / back (m), pelvis tilt / spine / chest (deg), knee out (deg). */
const SQUAT = { w: 0.14, toe: 14, drop: 0.34, back: 0.16, tilt: 26, spine: 12, chest: 4, neck: -14, kneeOut: 10, armUp: 118 };
/** Circles: arm cone half-angle (deg), arm forward of the side plane (deg). */
const CIRCLES = { cone: 22, fwd: 6 };
/** Gravity (m/s^2): flight apex from the flight time. */
const G = 9.81;

const LEG_JOINTS = ['l_hip', 'l_knee', 'l_ankle', 'r_hip', 'r_knee', 'r_ankle'] as const;
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };
const smooth = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const DEG = Math.PI / 180;

/**
 * Both legs solved onto ankle targets (pelvis at the zero root): half-spread w (m, from the midline), forward z0, the
 * knees bent `bend` deg (the hip height follows), feet toe-out `toe` deg and pitched `point` deg (+ = toes down).
 * `dz` / `dy` move the pelvis back / down (m) relative to the feet (squat), `kneeOut` turns the knees out.
 */
export function legsAt(j: JointPose, o: { w: number; z0: number; reach: number; toe: number; point?: number; heel?: number; kneeOut?: number; dy?: number; dz?: number }): void {
  const f = fkFull(j, ZERO);
  for (const s of ['l', 'r'] as const) {
    const sg = s === 'l' ? 1 : -1;
    const hip = f.pos[`${s}_hip`];
    // (the pelvis moves back by dz and down by dy: the ankle target moves forward and up relative to it)
    const ank = new Vector3(sg * o.w, 0, o.z0 + (o.dz ?? 0));
    const dx = ank.x - hip.x, dzz = o.z0 - hip.z;
    ank.y = hip.y + (o.dy ?? 0) - Math.sqrt(Math.max(0.01, o.reach * o.reach - dx * dx - dzz * dzz));
    // flat foot turned out, then pitched (+ toes down / heel up) about its own lateral axis
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), sg * o.toe * DEG);
    const pitch = (o.point ?? 0) + (o.heel ?? 0);
    if (pitch) q.multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), pitch * DEG));
    solveLeg(j, ZERO, s, ank, q, o.kneeOut ?? 0);
  }
}

/** Hip-to-ankle distance (m) of a leg bent `deg` at the knee (thigh 0.42, shin 0.40). */
export const reachOf = (deg: number) => { const T = 0.42, S = 0.4, b = deg * DEG; return Math.sqrt(T * T + S * S + 2 * T * S * Math.cos(b)); };

/** Ankle forward offset (m) of the standing pose (both feet under the hips). */
export function standZ(j: JointPose): number {
  const f = fkFull(j, ZERO);
  return (f.pos.l_ankle.z + f.pos.r_ankle.z) / 2 - f.pos.hips.z;
}

type Dir = [number, number, number];
const norm = (v: Dir): Dir => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

/**
 * Jack arms (left convention, chest frame): elevation `th` deg through the side plane (0 = down at the thigh, 180 =
 * straight up, past 180 = in over the head), the elbow a little bent toward the sweep (forward when low).
 */
function jackArm(th: number, elbow: number): Partial<Record<JointName, Euler>> {
  const r = th * DEG;
  const up: Dir = norm([Math.sin(r), -Math.cos(r), 0.05]);
  // bend direction: forward while the arm is low, along the sweep (in over the head) once it is high
  const k = smooth((th - 60) / 80);
  const sweep: Dir = [Math.cos(r), Math.sin(r), 0];
  const b = norm([sweep[0] * k, sweep[1] * k, 1 - k]);
  const e = elbow * DEG;
  const fore: Dir = norm([up[0] * Math.cos(e) + b[0] * Math.sin(e), up[1] * Math.cos(e) + b[1] * Math.sin(e), up[2] * Math.cos(e) + b[2] * Math.sin(e)]);
  return leftArm(up, fore, [0, 0, 0], b);
}

function bothArms(left: Partial<Record<JointName, Euler>>): Partial<Record<JointName, Euler>> {
  return { ...left, ...mirrorJoints(left) };
}

/** Rope arms: elbows in at the sides, the hands out at hip height, the wrist circling (phase a, rad; forward). */
function ropeArm(a: number, env: number): Partial<Record<JointName, Euler>> {
  const upper: Dir = norm([0.2, -1, 0.1]);
  const R = ROPE.wristR * env / 0.27;
  const fore: Dir = norm([0.45, -0.45 + R * Math.cos(a), 0.62 + R * Math.sin(a)]);
  return leftArm(upper, fore, [-12 * env * Math.cos(a), 0, 8], [0, 0, 1]);
}

/** Circle arms: straight out to the side, the arm line coning about the lateral axis at angle a (rad, + = forward over the top). */
function circleArm(a: number, env: number): Partial<Record<JointName, Euler>> {
  const c = CIRCLES.cone * DEG * env, f = CIRCLES.fwd * DEG;
  // out to the side, a little forward; cone: + up at a = 0, forward at a = pi/2
  const d: Dir = norm([Math.cos(c), Math.sin(c) * Math.cos(a) + 0.04, Math.sin(c) * Math.sin(a) + Math.sin(f)]);
  const fore: Dir = norm([d[0], d[1] + 0.06, d[2] + 0.03]);
  return leftArm(d, fore, [0, 0, 0], [0, 0, 1]);
}

const finish = (j: JointPose): JointPose => {
  const p = projectFeasible(j);
  for (const k of Object.keys(p) as JointName[]) p[k] = clampEuler(k, p[k]);
  return p;
};

/** The exercise's resting state (start and end of the hold): its stance, the arms at the cycle's start. */
export function exerciseBase(kind: ExerciseKind, joints: JointPose): JointPose {
  return exerciseAt(kind, joints, 1000, 0, 2, 0).joints;
}

/**
 * The exercise at `tMs` into the hold (period `periodMs`, `reps` repetitions; env 0..1 amplitude ramp). Joints:
 * `base` with the exercise's parts; lift = root height above the grounded pose (flights); back = pelvis shift (m)
 * backward from the beat's base (squat: the feet stay where they stand).
 */
export function exerciseAt(kind: ExerciseKind, base: JointPose, periodMs: number, tMs: number, reps = 1, env = 1): { joints: JointPose; lift: number; back: number } {
  const out = { ...base } as JointPose;
  for (const j of LEG_JOINTS) out[j] = [0, 0, 0];
  out.hips = [0, 0, 0];
  const z0 = standZ(out);
  const ph = ((tMs / periodMs) % 1 + 1) % 1;
  if (kind === 'jack') {
    // half cycle: contact (land, absorb, push) then flight; the cycle starts / ends mid-contact closed, the open
    // contact is centred on ph 0.5; the feet move only in the air
    const c = JACK.contact / 4, f = 0.5 - 2 * c; // half a contact / one flight, shares of the full cycle
    const H = periodMs / 1000;
    let spread: number, bend: number, lift = 0, point = 0;
    const inFlight = (u0: number) => (ph - u0) / f;
    if (ph < c) { spread = 0; bend = Math.cos((Math.PI / 2) * (ph / c)) * env; }
    else if (ph < c + f) { const u = inFlight(c); spread = smooth(u / 0.85); bend = 0; lift = flightLift(u, f * H); point = Math.sin(Math.PI * u); }
    else if (ph < 0.5 + c) { spread = 1; bend = Math.sin((Math.PI * (ph - c - f)) / (2 * c)); }
    else if (ph < 0.5 + c + f) { const u = inFlight(0.5 + c); spread = 1 - smooth(u / 0.85); bend = 0; lift = flightLift(u, f * H); point = Math.sin(Math.PI * u); }
    else { spread = 0; bend = Math.sin((Math.PI / 2) * ((ph - 0.5 - c - f) / c)) * env; }
    const w = JACK.wClosed + (JACK.wOpen - JACK.wClosed) * spread;
    legsAt(out, { w, z0, reach: reachOf(3 + JACK.bend * bend), toe: JACK.toeClosed + (JACK.toeOpen - JACK.toeClosed) * spread, point: JACK.toePoint * point });
    // arms: down at the closed landings, overhead at the open ones, dwelling a little at both ends
    const a = smooth(smooth((1 - Math.cos(2 * Math.PI * ph)) / 2));
    Object.assign(out, bothArms(jackArm(JACK.armLow + (JACK.armHigh - JACK.armLow) * a, JACK.elbowLow + (JACK.elbowHigh - JACK.elbowLow) * a)));
    return { joints: finish(out), lift: lift * (env > 0 ? 1 : 0), back: 0 };
  }
  if (kind === 'rope') {
    const c = ROPE.contact / 2, f = 1 - 2 * c;
    const H = periodMs / 1000;
    let bend: number, lift = 0, point = 0;
    if (ph < c) bend = Math.cos((Math.PI / 2) * (ph / c)) * env;
    else if (ph < c + f) { const u = (ph - c) / f; bend = 0; lift = flightLift(u, f * H) * env; point = Math.sin(Math.PI * u); }
    else bend = Math.sin((Math.PI / 2) * ((ph - c - f) / c)) * env;
    legsAt(out, { w: ROPE.w, z0, reach: reachOf(4 + ROPE.bend * bend), toe: 3, point: ROPE.toePoint * point * env, heel: ROPE.heel * env * (1 - point) });
    // the rope passes under the feet mid-flight: the hands lead it, at the bottom of their circle
    Object.assign(out, bothArms(ropeArm(2 * Math.PI * ph, env)));
    return { joints: finish(out), lift, back: 0 };
  }
  if (kind === 'squat') {
    // descend 45%, pause 10%, rise 45%
    const u = ph < 0.45 ? smoothEase(ph / 0.45) : ph < 0.55 ? 1 : 1 - smoothEase((ph - 0.55) / 0.45);
    const d = u * env;
    out.hips = [SQUAT.tilt * d, 0, 0];
    out.spine = [base.spine[0] + SQUAT.spine * d, base.spine[1], base.spine[2]];
    out.chest = [base.chest[0] + SQUAT.chest * d, base.chest[1], base.chest[2]];
    out.neck = [base.neck[0] + SQUAT.neck * d, base.neck[1], base.neck[2]];
    legsAt(out, { w: SQUAT.w, z0, reach: reachOf(3), toe: SQUAT.toe, dy: SQUAT.drop * d, dz: SQUAT.back * d, kneeOut: SQUAT.kneeOut * d });
    // arms rise forward (shoulder height in the world as the trunk leans), straight
    const th = (8 + SQUAT.armUp * d) * DEG;
    const up: Dir = norm([0.12 - 0.06 * d, -Math.cos(th), Math.sin(th)]);
    Object.assign(out, bothArms(leftArm(up, norm([up[0] - 0.02, up[1] + 0.05, up[2]]), [0, 0, 0], [0, 0, 1])));
    return { joints: finish(out), lift: 0, back: SQUAT.back * d };
  }
  // circles: forward for the first half of the reps, backward for the rest (a half-period reversal in between)
  legsAt(out, { w: 0.12, z0, reach: reachOf(3), toe: 6 });
  const P = periodMs, nF = Math.max(1, Math.floor(reps / 2)), tR = nF * P;
  let a: number;
  if (tMs <= tR - P / 4) a = (2 * Math.PI * tMs) / P;
  else if (tMs <= tR + P / 4) {
    // velocity ramps linearly from +w to -w over half a period: the hand eases to a stop over the top and turns back
    const t0 = tR - P / 4, tau = tMs - t0, Tw = P / 2, w = (2 * Math.PI) / P;
    a = (2 * Math.PI * t0) / P + w * (tau - (tau * tau) / Tw);
  } else a = (2 * Math.PI * (tR - P / 4)) / P - (2 * Math.PI * (tMs - tR - P / 4)) / P;
  Object.assign(out, bothArms(circleArm(a, env)));
  return { joints: finish(out), lift: 0, back: 0 };
}
const smoothEase = (x: number) => 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, x)));
/** Ballistic height (m) at flight progress u of a flight lasting `s` seconds. */
const flightLift = (u: number, s: number) => (G * s * s / 2) * u * (1 - u);

/** Flight windows (ms from the hold start; both feet in the air) over `reps` repetitions, for the lively stance hand-off. */
export function exerciseSwings(kind: ExerciseKind, periodMs: number, reps: number): { foot: 'l' | 'r'; t0: number; t1: number }[] {
  const out: { foot: 'l' | 'r'; t0: number; t1: number }[] = [];
  const add = (a: number, b: number) => { out.push({ foot: 'l', t0: a, t1: b }, { foot: 'r', t0: a, t1: b }); };
  for (let k = 0; k < reps; k++) {
    const t = k * periodMs;
    if (kind === 'jack') {
      const c = JACK.contact / 4, f = 0.5 - 2 * c;
      add(t + c * periodMs, t + (c + f) * periodMs);
      add(t + (0.5 + c) * periodMs, t + (0.5 + c + f) * periodMs);
    } else if (kind === 'rope') {
      const c = ROPE.contact / 2;
      add(t + c * periodMs, t + (1 - c) * periodMs);
    }
  }
  return out;
}
