// In-place leg cycles (docs/legcycle.md): marching, running / jogging, stomping and foot tapping on the spot.
//
// The library's 'march' legs pose is a still (left knee up) with a joint-angle oscillation layered on it. Compiled as
// a pose, the move into the beat lifted the left knee, the hold alternated the knees at one fixed march period
// (1.15 s, ~1.7 steps/s for every run / jog / stomp) and the hold ended back on the pose: the left knee stayed lifted
// through the settle (audit 2026-12-23: "run in place" = one knee lifted and held, 3/3 seeds; a foot "tap" = a knee
// lift). The arms were whatever still pose the router or self-correct put there: "swing the arms forward and back"
// solved as a custom pose reads as arms held straight forward.
//
// Here a beat on the spot (root 'stay') whose legs pick is 'march' (or 'stand' / 'stand_wide' when its words name the
// action on the spot) is classified from the beat's words, and the hold plays a cycle that starts and ends on both
// feet:
//   march  alternating knee lifts at 1.85 steps/s, knee leads the hip so the foot leaves the floor vertically (no
//          scuff), arms swing nearly straight in opposition
//   run    run / jog / sprint: 2.8 steps/s, shorter thigh lift with more heel recovery, the stance knee absorbs each
//          landing (the hips bob), arms pump with the elbows at ~90 deg in opposition, a slight forward lean
//   stomp  emphatic stomps (stomp.ts, docs/stomp.md): one per period, the count / feet from the words, any standing
//          or stepping legs and a stay / step root (HUMANOID_STOMP=0: the old 1.8 stomps/s march-like cycle)
//   tap    one foot (right unless the words say left): the heel stays planted, the forefoot taps at 2-2.6 Hz while
//          the rest of the body holds (no knee lift)
// Cadences: real running in place 2.6-3 steps/s (CMU / Bandai runs 3-3.75 steps/s travelling), marching 1.6-2 steps/s
// (CMU 113_09 march 1.63), foot tapping to music 2 Hz (120 bpm), impatient tapping faster.
//
// Pure; browser-safe.
import type { BodyPart, Euler, JointName, RootMove, Tempo } from './types.js';
import { FOOT_TAP_LEGS, getPose, leftArm, mirrorJoints } from './poses.js';
import { Quaternion, Vector3 } from 'three';
import { clampEuler, FOOT_HEEL, FOOT_TOE, fkFull, type JointPose } from './skeleton.js';
import { solveLeg } from './gait.js';
import { STOMP_STAGING, stompAt, stompBase, stompOnSpot, stompPeriod, stompReps, stompSpec, stompSwings, type StompCycle, type StompSpec } from './stomp.js';
import { EXERCISE_PERIOD, exerciseAt, exerciseBase, exerciseCount, exerciseKind, exerciseSwings, type ExerciseKind } from './exercise.js';

/** Exercise kinds (exercise.ts, docs/exercise.md) play through the same hold plumbing. */
export type LegCycleKind = 'march' | 'run' | 'stomp' | 'tap' | 'hop' | 'bounce' | ExerciseKind;
type StepKind = Exclude<LegCycleKind, 'tap' | 'hop' | 'bounce' | ExerciseKind>;

const envOf = (k: string): string | undefined => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[k];
/**
 * A foot tap that reads (docs/gen-bench.md "Small moves"; env HUMANOID_TAP_READ=0: the old tap, the forefoot lifting
 * 13 deg, invisible on the held-out sheets). The forefoot comes up 22 deg (the toes ~8 cm) with the heel kept on the
 * floor, a slow rise and a quick strike, and the tapping side's hip drops 3 deg over the hold (the weight is on the
 * standing foot: footlock.ts support).
 */
export const tapReadOn = (): boolean => envOf('HUMANOID_TAP_READ') !== '0';
/**
 * A bounce on the spot as a whole-body leg cycle, opt-in (env HUMANOID_BOUNCE_CYCLE=1; docs/gen-bench.md "Small moves":
 * blind pairwise preferred the old bounce on natural 5 / 5 and realism v2.1 scored it lower). Off: the
 * 'bounce' legs pose's own joint oscillation, knees 0-36 deg on flat feet, which read as a crouch on the sheets, and a
 * 'march' pick for "bounces in place" marched). A small dip into the knees (2 cm), up onto the balls of the feet (heels ~4.5
 * cm up, the body over the forefeet), ~2.3 Hz; the elbows, chest and head follow a little behind.
 */
export const bounceCycleOn = (): boolean => envOf('HUMANOID_BOUNCE_CYCLE') === '1';
/** A bounce on the spot named by the words (not bouncing a ball / a baby). */
const BOUNCE_RE = /\bbounc(?:e|es|ed|ing|y)\b(?!\s+(?:a|the|his|her|their|your|my)\s+(?:\w+\s+)?(?:ball|baby|kid|child|toddler|basketball))/;
const EXERCISES = new Set<string>(['jack', 'rope', 'squat', 'circles']);
/** A whole-body exercise cycle (exercise.ts): jumping jacks, jump rope, squats, arm circles. */
export const isExercise = (k: LegCycleKind): k is ExerciseKind => EXERCISES.has(k);

export interface LegCycle {
  kind: LegCycleKind;
  /** Full cycle (ms): two steps (march / run / stomp), one tap (tap). */
  periodMs: number;
  /** Tapping foot (tap) / the foot hopped on (hop). */
  side: 'l' | 'r';
  /** Arms the cycle drives (an opposite-arm swing / pump): their pick was rest, a swing pose or a custom swing. */
  arms: ('l' | 'r')[];
  /** Run: the trunk takes the running lean (the spine pick was upright or lean_forward). */
  trunk: boolean;
  /** Run: high knees (thighs to horizontal, quicker). */
  high?: boolean;
  /** Exercise: the repetitions the words name (absent: the script's count, else the kind's default). Stomp: the stomps. */
  reps?: number;
  /** Stomp (stomp.ts, docs/stomp.md): the words' count / feet / style; periodMs is then one stomp. */
  stomp?: StompSpec;
}

const TAP_RE = /\btap\w*\b(?:\s+[\w']+){0,4}?\s+(?:foot|feet|toes?|heels?)\b|\b(?:foot|toe)[- ]?tap\w*/;
const STOMP_RE = /\bstomp\w*/;
const RUN_RE = /\b(?:run|runs|running|jog\w*|sprint\w*|high[- ]knees?)\b/;
const HIGH_KNEE_RE = /\bhigh[- ]knees?\b/;
const MARCH_RE = /\bmarch\w*/;
const IN_PLACE_RE = /\bin place\b|\bon the spot\b|\bin one place\b|\bstationary\b|\bwithout (?:moving|going|travel\w*)\b/;
/** A custom arm pose whose note describes a swinging / pumping arm (a motion a still pose cannot show). */
const SWING_NOTE_RE = /\b(?:swing\w*|swung|pump\w*|oppos\w*|alternat\w*|in rhythm|back and forth|forward and back)\b/;
const SWING_PICKS = new Set(['rest', 'swing_forward', 'swing_back']);
const LEGS_OK = new Set(['march', 'stand', 'stand_wide']);
/** Hopping on one foot ("hop on one foot", "hops on the right foot", "one-footed hops", hopscotch). */
const HOP1_RE = /\bhop\w*\b(?:\s+[\w']+){0,4}?\s+on\s+(?:one|1|a single|the (?:left|right)|(?:his|her|their|your|my) (?:left|right))(?:\s+(?:foot|leg))?\b|\bone[- ](?:footed|legged) hop|\bhop\w* one[- ](?:footed|legged)\b|\bon one (?:foot|leg)\b[^.]*\bhop\w*|\bhopscotch\b/;
const HOP_LEGS = new Set(['jump_tuck', 'march', 'stand', 'stand_wide']);

/** Base periods (ms), before the tempo factor. */
export const LEG_CYCLE_PERIOD: Record<LegCycleKind, number> = { march: 1080, run: 720, stomp: 1100, tap: 440, hop: 520, bounce: 440, ...EXERCISE_PERIOD };
const TEMPO_FACTOR: Record<string, number> = { snappy: 0.92, normal: 1, slow: 1.25 };

/** The leg action the words name outright (undefined = none named). */
export function namedLegAction(text: string): LegCycleKind | undefined {
  const t = text.toLowerCase();
  if (TAP_RE.test(t)) return 'tap';
  if (STOMP_RE.test(t)) return 'stomp';
  if (RUN_RE.test(t)) return 'run';
  if (MARCH_RE.test(t)) return 'march';
  return undefined;
}

/**
 * The words' in-place leg action for a beat on the spot (undefined = none: the pose path as before). `prompt`: when
 * the prompt names exactly one leg action and the beat's words name another (or none), the prompt's wins on 'march'
 * legs: the script writer sometimes rewrites "tap foot impatiently" as "marches impatiently in place".
 */
export function legCycleKind(text: string, legs: string, root: RootMove | string, prompt?: string): LegCycleKind | undefined {
  const t = text.toLowerCase();
  // a foot-tap legs pick (poses.ts FOOT_TAP_LEGS, the extra vocabulary) taps on the spot whatever the words say
  if (FOOT_TAP_LEGS[legs] && root === 'stay') return 'tap';
  // whole-body exercises (exercise.ts): their own words name them, on any standing legs, on the spot or a hop root
  const ex = exerciseKind(t, legs, root, prompt);
  if (ex) return ex;
  // one-footed hops: a hop root or on the spot; the prompt names it when the beat says only "hops" (a two-footed
  // jump_tuck hop was staged before: both knees tucked, one hop)
  if ((root === 'hop' || root === 'stay') && HOP_LEGS.has(legs) && (HOP1_RE.test(t) || (/\bhop\w*/.test(t) && !!prompt && HOP1_RE.test(prompt.toLowerCase())))) return 'hop';
  // stomps (stomp.ts): the beat's own words stomp a foot, on standing / stepping legs, a root that stays or steps
  if (stompOnSpot(t, legs, root)) return 'stomp';
  // a bounce on the spot: the 'bounce' legs pick, or standing / march legs whose words bounce and name no other leg action
  if (bounceCycleOn() && root === 'stay' && (legs === 'bounce' || (LEGS_OK.has(legs) && BOUNCE_RE.test(t) && !namedLegAction(t)))) return 'bounce';
  if (root !== 'stay' || !LEGS_OK.has(legs)) return undefined;
  const own = namedLegAction(t);
  const fromPrompt = prompt ? namedLegAction(prompt) : undefined;
  if (legs === 'march' && fromPrompt && fromPrompt !== own) {
    const p = prompt!.toLowerCase();
    const named = [TAP_RE, STOMP_RE, RUN_RE, MARCH_RE].filter((re) => re.test(p)).length;
    if (named === 1) return fromPrompt;
  }
  if (TAP_RE.test(t) || (legs === 'march' && /\btap\w*/.test(t))) return 'tap';
  if (STOMP_RE.test(t) && (legs === 'march' || !/\bstomp\w* (?:off|away|out|over|across|to)\b/.test(t))) return 'stomp';
  if (RUN_RE.test(t) && (legs === 'march' || IN_PLACE_RE.test(t))) return 'run';
  if (legs === 'march' || (MARCH_RE.test(t) && IN_PLACE_RE.test(t))) return 'march';
  return undefined;
}

/**
 * The beat's leg cycle, or undefined. `describe` gives a pose's description (custom poses carry the director's note);
 * `prompt` as in legCycleKind.
 */
export function legCycleOf(text: string, poses: Partial<Record<BodyPart, string>>, root: RootMove | string, tempo: Tempo | string, describe: (part: BodyPart, name: string) => string | undefined, prompt?: string): LegCycle | undefined {
  const kind = legCycleKind(text, poses.legs ?? 'stand', root, prompt);
  if (!kind) return undefined;
  if (isExercise(kind)) {
    // both arms are the exercise's; the count from the beat's words, else (a one-beat exercise) the prompt's
    const reps = exerciseCount(text) ?? (prompt && exerciseKind(prompt, 'stand', 'stay') === kind ? exerciseCount(prompt) : undefined);
    return { kind, periodMs: Math.round(EXERCISE_PERIOD[kind] * (TEMPO_FACTOR[tempo] ?? 1)), side: 'r', arms: ['l', 'r'], trunk: false, ...(reps ? { reps } : {}) };
  }
  if (kind === 'stomp' && STOMP_STAGING.on) {
    // emphatic stomps: the arms tense unless they do something else (a point, a cross)
    const spec = stompSpec(text, prompt);
    const arms = (['l', 'r'] as const).filter((s) => SWING_PICKS.has(poses[s === 'l' ? 'left_arm' : 'right_arm'] ?? 'rest'));
    return { kind, periodMs: stompPeriod(spec.toddler, tempo), side: spec.sides[0], arms, trunk: false, stomp: spec, ...(spec.reps ? { reps: spec.reps } : {}) };
  }
  // tap side / speed words: the beat's, else the prompt's
  const t = `${text} ${kind === 'tap' && !TAP_RE.test(text.toLowerCase()) ? prompt ?? '' : ''}`.toLowerCase();
  let periodMs = LEG_CYCLE_PERIOD[kind];
  if (kind === 'tap') periodMs = /\bimpatien\w*|\bannoy\w*|\birritat\w*|\bwait\w*|\bbored\b|\bnervous\w*/.test(t) ? 380 : /\bmusic\b|\bbeat\b|\brhythm\w*|\bsong\b|\btune\b/.test(t) ? 500 : periodMs;
  periodMs = Math.round(periodMs * (TEMPO_FACTOR[tempo] ?? 1));
  const arms: ('l' | 'r')[] = [];
  if (kind !== 'tap' && kind !== 'hop' && kind !== 'bounce') for (const s of ['l', 'r'] as const) {
    const part: BodyPart = s === 'l' ? 'left_arm' : 'right_arm';
    const pick = poses[part] ?? 'rest';
    if (SWING_PICKS.has(pick) || (pick.startsWith('c_') && SWING_NOTE_RE.test((describe(part, pick) ?? '').toLowerCase()))) arms.push(s);
  }
  const side: 'l' | 'r' = (kind === 'tap' ? FOOT_TAP_LEGS[poses.legs ?? ''] : undefined) ?? (/\bleft\b/.test(t) && !/\bright\b/.test(t) ? 'l' : 'r');
  // (hop: the stance foot named, else the right)
  const high = kind === 'run' && (HIGH_KNEE_RE.test(t) || (!!prompt && HIGH_KNEE_RE.test(prompt.toLowerCase()) && !/\b(?:slow\w*|settl\w*|stops?|walk\w*)\b/.test(t)));
  if (high) periodMs = Math.round(HIGH_KNEE_PERIOD * (TEMPO_FACTOR[tempo] ?? 1));
  return { kind, periodMs, side, arms, trunk: kind === 'run' && (poses.spine === 'upright' || poses.spine === 'lean_forward' || !poses.spine), ...(high ? { high } : {}) };
}

// ---------- shape ----------
type Dir = [number, number, number];
/** Rotate a chest-frame direction about the lateral axis: +a swings a hanging arm forward. */
const fwd = (v: Dir, a: number): Dir => {
  const r = (a * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return [v[0], v[1] * c + v[2] * s, -v[1] * s + v[2] * c];
};

interface LegShape { hip: number; knee: number; toe: number; warp: number }
/** Peak hip flexion / knee flexion / toe point (deg) per kind; warp > 1 = slow rise, fast strike. */
const LEG: Record<StepKind, LegShape> = {
  march: { hip: 62, knee: 88, toe: 8, warp: 1 },
  run: { hip: 56, knee: 98, toe: 16, warp: 1 },
  stomp: { hip: 52, knee: 72, toe: 0, warp: 1.6 },
};
interface ArmShape { upper: Dir; fore: Dir; swing: number; foreGain: number }
/** Arm base (chest-frame directions, left arm), swing amplitude (deg) and the forearm's extra swing ratio. */
/** High knees: the thigh comes up to about horizontal, the foot under the knee; 3.1 steps/s. */
const HIGH_KNEE: LegShape = { hip: 88, knee: 96, toe: 14, warp: 1 };
const HIGH_KNEE_PERIOD = 640;
const ARM: Record<StepKind, ArmShape> = {
  // nearly straight, swung from the shoulder
  march: { upper: [0.12, -1, 0], fore: [0.08, -1, 0.3], swing: 24, foreGain: 1.15 },
  // elbow ~90 deg, hands at the waist, pumped forward and back
  run: { upper: [0.12, -1, -0.14], fore: [0.04, -0.12, 1], swing: 30, foreGain: 1.3 },
  stomp: { upper: [0.12, -1, 0], fore: [0.08, -1, 0.42], swing: 14, foreGain: 1.1 },
};
/** Run: stance-knee bend at mid-stance (deg); the grounded hips drop with it (the bounce). */
const RUN_ABSORB = 13;
/** Hip share of a stance-knee bend that keeps the ankle under the hip (thigh 0.42 m, shin 0.40 m: 0.40 / 0.82). */
const ABSORB_HIP = 0.488;
/** Run trunk lean (spine, chest pitch, deg). */
const RUN_TRUNK: [number, number] = [7, 3];
/** Tap: forefoot lift (deg dorsiflexion) and the share of the period the forefoot is up. */
const TAP_DEG = 13;
/** Hop: free leg hip / knee (deg), flight share of the period, apex height (m), stance-knee bend at mid-stance (deg). */
const HOP_FREE: [number, number] = [-28, 80];
const HOP_FLIGHT = 0.4;
const HOP_APEX = 0.06;
const HOP_ABSORB = 22;
const TAP_UP = 0.55;

const STAND = () => getPose('legs', 'stand')!.joints as Partial<Record<JointName, Euler>>;

function armJoints(kind: StepKind, side: 'l' | 'r', a: number): Partial<Record<JointName, Euler>> {
  const s = ARM[kind];
  const af = a >= 0 ? a * s.foreGain : a / s.foreGain;
  const j = leftArm(fwd(s.upper, a), fwd(s.fore, af));
  return side === 'l' ? j : mirrorJoints(j);
}

const LEG_JOINTS = ['hips', 'l_hip', 'l_knee', 'l_ankle', 'r_hip', 'r_knee', 'r_ankle'] as const;

/**
 * The cycle's resting state: both feet down, driven arms at their swing centre, the running lean. `legsFrom` = the
 * standing legs the cycle starts from (the beat's own stand / the previous standing pose, with the character's
 * stance: replacing them by the plain library stand slid both feet ~5 cm during the move); absent = library stand.
 */
export function legCycleBase(c: LegCycle, joints: JointPose, legsFrom?: JointPose): JointPose {
  if (isExercise(c.kind)) return exerciseBase(c.kind, joints);
  const out = { ...joints };
  const st = legsFrom ?? (STAND() as Partial<JointPose>);
  for (const j of LEG_JOINTS) if (st[j]) out[j] = [...st[j]!] as Euler;
  if (c.stomp) return stompBase(stompCycle(c), out);
  if (c.kind !== 'tap' && c.kind !== 'hop' && c.kind !== 'bounce') for (const s of c.arms) Object.assign(out, armJoints(c.kind as StepKind, s, 0));
  if (c.kind === 'hop') {
    // the free leg folds up behind (thigh a little forward, shin back), foot relaxed
    const f = c.side === 'l' ? 'r' : 'l';
    const hip = out[`${f}_hip`], knee = out[`${f}_knee`];
    out[`${f}_hip`] = clampEuler(`${f}_hip`, [HOP_FREE[0], hip[1], hip[2]]);
    out[`${f}_knee`] = clampEuler(`${f}_knee`, [HOP_FREE[1], knee[1], knee[2]]);
    out[`${f}_ankle`] = clampEuler(`${f}_ankle`, [-(HOP_FREE[0] + HOP_FREE[1]) + 18, out[`${f}_ankle`][1], out[`${f}_ankle`][2]]);
  }
  if (c.kind === 'run' && c.trunk) { out.spine = [RUN_TRUNK[0], out.spine[1], out.spine[2]]; out.chest = [RUN_TRUNK[1], out.chest[1], out.chest[2]]; }
  return out;
}

/** A stomp cycle's parameters (its count: c.reps as compile resolved it, else the words' / the default). */
function stompCycle(c: LegCycle): StompCycle {
  const s = c.stomp!;
  return { periodMs: c.periodMs, reps: c.reps ?? stompReps(s), sides: s.sides, toddler: s.toddler, arms: c.arms };
}

/** Lift profile of one swing (s in [0, 1)): 0 -> 1 -> 0. */
const liftU = (s: number, warp: number) => (s <= 0 || s >= 1 ? 0 : Math.sin(Math.PI * Math.pow(s, warp)));

// ---------- tap: heel-planted forefoot lift ----------
let tapTable: [number, number][] | undefined;
/** Right-heel position (m: height, forward) of a pose, root at the origin. */
function heelYZ(j: Partial<JointPose>): [number, number] {
  const f = fkFull(j, { x: 0, y: 0, z: 0, yaw: 0 });
  const p = new Vector3(...FOOT_HEEL).applyQuaternion(f.rot.r_ankle).add(f.pos.r_ankle);
  return [p.y, p.z];
}
/**
 * Hip / knee offsets (deg) that keep the heel where it stands while the forefoot lifts `deg`: dorsiflexing about the
 * ankle alone sinks the heel ~1.2 cm and slides it ~2 cm forward at 18 deg (the grounding turned the sink into a
 * whole-body bob per tap). Newton on (hip, knee) per degree, tabulated on first use (right leg; the legs mirror).
 */
function tapLeg(deg: number): [number, number] {
  if (!tapTable) {
    const st = STAND() as Partial<JointPose>;
    const [y0, z0] = heelYZ(st);
    const at = (d: number, dh: number, dk: number) => heelYZ({
      ...st, r_hip: [st.r_hip![0] + dh, st.r_hip![1], st.r_hip![2]], r_knee: [st.r_knee![0] + dk, 0, 0],
      r_ankle: [st.r_ankle![0] - dh - dk - d, st.r_ankle![1], st.r_ankle![2]],
    });
    tapTable = [];
    let dh = 0, dk = 0;
    for (let d = 0; d <= 30; d++) {
      for (let it = 0; it < 12; it++) {
        const [y, z] = at(d, dh, dk);
        const ey = y - y0, ez = z - z0;
        if (Math.hypot(ey, ez) < 1e-5) break;
        const e = 0.01;
        const [yh, zh] = at(d, dh + e, dk), [yk, zk] = at(d, dh, dk + e);
        const a = (yh - y) / e, b = (yk - y) / e, c = (zh - z) / e, dd = (zk - z) / e;
        const det = a * dd - b * c;
        if (Math.abs(det) < 1e-12) break;
        dh -= (dd * ey - b * ez) / det;
        dk -= (-c * ey + a * ez) / det;
      }
      tapTable.push([dh, dk]);
    }
  }
  const d = Math.max(0, Math.min(30, deg));
  const i = Math.floor(d), f = d - i, a = tapTable[i], b = tapTable[Math.min(30, i + 1)];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}

// ---------- tap that reads / bounce: the legs solved onto foot targets, the root moved (HUMANOID_TAP_READ, HUMANOID_BOUNCE_CYCLE) ----------
const ZERO_ROOT = { x: 0, y: 0, z: 0, yaw: 0 };
const X_AXIS = new Vector3(1, 0, 0);
const sstep = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
/**
 * Tap that reads: forefoot lift (deg; the heel kept on the floor), the tapping side's pelvis drop (deg of roll over the
 * hold, eased in / out over rollMs), the lift's warp (> 1: slow rise, quick strike). The weight is already over the
 * standing foot through the tap (footlock.ts support, the tap's hold window); a pelvis shift here as well fought it
 * (the root jumped 3-4 cm at each tap's peak where the lively stance's flat-foot gate let go), as did a heel lift.
 */
const TAP2 = { deg: 22, roll: 3, rollMs: 260, warp: 1.3 };
/**
 * Bounce: knee dip (m the ankles come up toward the pelvis), heel rise (deg of plantar flexion about the toes), the
 * follow-through (elbow flex, chest and head pitch, deg) and its lag (share of the period). Real ranges: AIST++ grooves
 * dip 7 cm median per count (p75 13), knee range 30 deg median (p75 45) (data/dance/aist-groove.json). Here a springy
 * bounce on the balls of the feet: the heels ~4.5 cm up, a 2 cm dip, ~6.5 cm of hip travel. A deeper dip (5 cm, heels
 * 18 deg, ~10 cm of travel) read more but scored worse on realism v2.1 on the bounce clips (0.334 vs 0.350; the old
 * flat-footed pose 0.360; heels alone 0.315, the dip alone 0.299).
 */
const BOUNCE = { drop: 0.02, heel: 12, elbow: 7, chest: 2, head: 3, lag: 0.1 };
const footRot = (q: Quaternion, deg: number) => q.clone().multiply(new Quaternion().setFromAxisAngle(X_AXIS, (deg * Math.PI) / 180));

/** The tap that reads (see TAP2): `reps` whole periods. */
function tapReadAt(c: LegCycle, base: JointPose, tMs: number, env: number, reps: number): { joints: JointPose; lift: number } {
  const P = c.periodMs, D = Math.max(1, reps) * P;
  const ph = ((tMs / P) % 1 + 1) % 1;
  const sg = c.side === 'l' ? -1 : 1;
  // the free hip drops over the hold; the first tap starts small, the taps keep their size to the last
  const sh = sstep(tMs / TAP2.rollMs) * sstep((D - tMs) / TAP2.rollMs);
  const te = env * sstep((tMs - 0.2 * P) / (0.6 * P));
  const s = ph / TAP_UP;
  const deg = te * TAP2.deg * (s < 1 ? liftU(s, TAP2.warp) : 0);
  const f0 = fkFull(base, ZERO_ROOT);
  const out = { ...base };
  const roll = sg * TAP2.roll * sh;
  out.hips = clampEuler('hips', [base.hips[0], base.hips[1], base.hips[2] + roll]);
  out.spine = clampEuler('spine', [base.spine[0], base.spine[1], base.spine[2] - 0.55 * roll]);
  for (const ft of ['l', 'r'] as const) {
    const tgt = f0.pos[`${ft}_ankle`].clone(), q0 = f0.rot[`${ft}_ankle`];
    let q = q0;
    if (ft === c.side && deg > 1e-4) {
      // the foot turns toes-up, the ankle rising so the heel stays on the floor (it brushes forward, unloaded; a pivot
      // about the heel slid the ankle 3 cm back and forth: foot_sliding on the standing check)
      q = footRot(q0, -deg);
      const hv = new Vector3(...FOOT_HEEL);
      tgt.y += Math.max(0, hv.clone().applyQuaternion(q0).y - hv.applyQuaternion(q).y);
    }
    solveLeg(out, ZERO_ROOT, ft, tgt, q);
  }
  return { joints: out, lift: 0 };
}

/** The bounce (see BOUNCE): down first; back = the pelvis shift (m, + = backward) that keeps the body over the forefeet. */
function bounceAt(c: LegCycle, base: JointPose, tMs: number, env: number): { joints: JointPose; lift: number; back: number } {
  const ph = ((tMs / c.periodMs) % 1 + 1) % 1;
  // w < 0: the dip, w > 0: the rise onto the balls of the feet
  const w = -Math.sin(2 * Math.PI * ph);
  const dip = env * BOUNCE.drop * Math.max(0, -w), rise = env * BOUNCE.heel * Math.max(0, w);
  const f0 = fkFull(base, ZERO_ROOT);
  const out = { ...base };
  let fwd = 0;
  const tg: Partial<Record<'l' | 'r', { a: Vector3; q: Quaternion }>> = {};
  for (const ft of ['l', 'r'] as const) {
    const a0 = f0.pos[`${ft}_ankle`], q0 = f0.rot[`${ft}_ankle`];
    // heels up about the toes: the ankle rises (the grounding lifts the body) and comes forward (the root follows)
    const t0 = new Vector3(...FOOT_TOE).applyQuaternion(q0).add(a0);
    const q = footRot(q0, rise);
    const a1 = t0.sub(new Vector3(...FOOT_TOE).applyQuaternion(q));
    fwd += (a1.z - a0.z) / 2;
    tg[ft] = { a: new Vector3(a0.x, a0.y + dip, a0.z), q };
  }
  for (const ft of ['l', 'r'] as const) solveLeg(out, ZERO_ROOT, ft, tg[ft]!.a, tg[ft]!.q);
  // the arms, chest and head follow a beat behind (the elbows fold on the way down)
  const wl = -Math.sin(2 * Math.PI * (ph - BOUNCE.lag)), dl = env * Math.max(0, -wl), ul = env * wl;
  for (const e of ['l_elbow', 'r_elbow'] as const) out[e] = clampEuler(e, [base[e][0] - BOUNCE.elbow * dl, base[e][1], base[e][2]]);
  out.chest = clampEuler('chest', [base.chest[0] + BOUNCE.chest * -ul, base.chest[1], base.chest[2]]);
  const hl = -Math.sin(2 * Math.PI * (ph - 1.5 * BOUNCE.lag)) * env;
  out.head = clampEuler('head', [base.head[0] + BOUNCE.head * Math.max(0, -hl) - 0.5 * BOUNCE.head * Math.max(0, hl), base.head[1], base.head[2]]);
  return { joints: out, lift: 0, back: -fwd };
}

/**
 * The cycle at `tMs` into the hold (env: 0..1 amplitude envelope). Joints = `base` (legCycleBase) with the legs, the
 * driven arms and (run) the stance absorb applied; lift = root height above the grounded pose (always 0: the feet
 * carry the bounce through the grounding).
 */
export function legCycleAt(c: LegCycle, base: JointPose, tMs: number, env = 1, reps = 1, body = false): { joints: JointPose; lift: number; back?: number } {
  if (isExercise(c.kind)) return exerciseAt(c.kind, base, c.periodMs, tMs, reps, env);
  // (body: the compile's hold; handlook's tap keeps the old tap)
  if (c.kind === 'tap' && body && tapReadOn()) return tapReadAt(c, base, tMs, env, reps);
  if (c.kind === 'bounce') return bounceAt(c, base, tMs, env);
  // (stomps: every stomp at full strength, no envelope)
  if (c.stomp) return { joints: stompAt(stompCycle(c), base, tMs), lift: 0 };
  const out = { ...base };
  const ph = ((tMs / c.periodMs) % 1 + 1) % 1;
  if (c.kind === 'tap') {
    const s = ph / TAP_UP;
    const deg = env * TAP_DEG * (s < 1 ? Math.sin(Math.PI * s) : 0);
    const [dh, dk] = tapLeg(deg);
    const sd = c.side;
    const hip = base[`${sd}_hip`], knee = base[`${sd}_knee`], ankle = base[`${sd}_ankle`];
    out[`${sd}_hip`] = clampEuler(`${sd}_hip`, [hip[0] + dh, hip[1], hip[2]]);
    out[`${sd}_knee`] = clampEuler(`${sd}_knee`, [knee[0] + dk, knee[1], knee[2]]);
    out[`${sd}_ankle`] = clampEuler(`${sd}_ankle`, [ankle[0] - dh - dk - deg, ankle[1], ankle[2]]);
    return { joints: out, lift: 0 };
  }
  if (c.kind === 'hop') {
    // flight (phase 0 .. HOP_FLIGHT, the stance leg straight), then the landing bend and push-off on the stance leg
    const sd = c.side;
    const g = ph < HOP_FLIGHT ? 0 : Math.sin((Math.PI * (ph - HOP_FLIGHT)) / (1 - HOP_FLIGHT));
    const lift = ph < HOP_FLIGHT ? env * HOP_APEX * Math.sin((Math.PI * ph) / HOP_FLIGHT) : 0;
    const a = env * HOP_ABSORB * g;
    const hip = base[`${sd}_hip`], knee = base[`${sd}_knee`], ankle = base[`${sd}_ankle`];
    out[`${sd}_hip`] = clampEuler(`${sd}_hip`, [hip[0] - a * ABSORB_HIP, hip[1], hip[2]]);
    out[`${sd}_knee`] = clampEuler(`${sd}_knee`, [knee[0] + a, knee[1], knee[2]]);
    // in the air the foot points a little (toes leave last), flat on the floor
    const toe = ph < HOP_FLIGHT ? 14 * env * Math.sin((Math.PI * ph) / HOP_FLIGHT) : 0;
    out[`${sd}_ankle`] = clampEuler(`${sd}_ankle`, [ankle[0] + a * ABSORB_HIP - a + toe, ankle[1], ankle[2]]);
    return { joints: out, lift };
  }
  const L = c.high ? HIGH_KNEE : LEG[c.kind];
  for (const s of ['l', 'r'] as const) {
    // left swings in the first half of the period, right in the second
    const sp = s === 'l' ? ph * 2 : ph * 2 - 1;
    const swing = sp >= 0 && sp < 1;
    const u = swing ? env * liftU(sp, L.warp) : 0;
    // the knee leads the hip: ratio knee/hip 2 at lift-off (the foot rises straight up), the pose's ratio at the top
    const hipF = L.hip * u;
    const ratio = 2 - (2 - L.knee / L.hip) * u;
    let kneeF = hipF * ratio, hipFx = hipF;
    // run: the stance knee absorbs the landing (hip and ankle share it so the foot stays flat under the hips)
    if (c.kind === 'run' && !swing) {
      const st = s === 'l' ? ph * 2 - 1 : ph * 2; // stance progress of this leg (0 = the other foot lifts off)
      const a = env * RUN_ABSORB * Math.sin(Math.PI * Math.max(0, Math.min(1, st)));
      kneeF += a; hipFx += a * ABSORB_HIP;
    }
    const hip = base[`${s}_hip`], knee = base[`${s}_knee`], ankle = base[`${s}_ankle`];
    out[`${s}_hip`] = clampEuler(`${s}_hip`, [hip[0] - hipFx, hip[1], hip[2]]);
    out[`${s}_knee`] = clampEuler(`${s}_knee`, [knee[0] + kneeF, knee[1], knee[2]]);
    // foot flat (the ankle undoes the shank's pitch), toes pointing down by the kind's toe angle near the top only
    // (cubed: early in the lift the toe would drop faster than the foot rises and scrape the floor)
    out[`${s}_ankle`] = clampEuler(`${s}_ankle`, [ankle[0] + hipFx - kneeF + L.toe * u * u * u, ankle[1], ankle[2]]);
  }
  if (c.arms.length) {
    // opposite arm forward with each knee: left knee up at phase 0.25 -> left arm back, right arm forward
    const a = env * ARM[c.kind].swing * Math.sin(2 * Math.PI * ph);
    for (const s of c.arms) Object.assign(out, armJoints(c.kind, s, s === 'l' ? -a : a));
  }
  return { joints: out, lift: 0 };
}

/**
 * Lift windows (ms from the hold start) of each foot over a hold of `durMs` (whole periods): march / run / stomp
 * lift left then right every period, a tap lifts the tapping forefoot. For the lively stance's foot hand-off.
 */
export function legCycleSwings(c: LegCycle, durMs: number): { foot: 'l' | 'r'; t0: number; t1: number }[] {
  if (isExercise(c.kind)) return exerciseSwings(c.kind, c.periodMs, Math.round(durMs / c.periodMs));
  if (c.stomp) return stompSwings({ ...stompCycle(c), reps: Math.round(durMs / c.periodMs) });
  const out: { foot: 'l' | 'r'; t0: number; t1: number }[] = [];
  const n = Math.round(durMs / c.periodMs);
  for (let k = 0; k < n; k++) {
    const t = k * c.periodMs;
    if (c.kind === 'bounce') continue;
    if (c.kind === 'tap') out.push({ foot: c.side, t0: t, t1: t + TAP_UP * c.periodMs });
    else if (c.kind === 'hop') out.push({ foot: c.side, t0: t, t1: t + HOP_FLIGHT * c.periodMs });
    else out.push({ foot: 'l', t0: t, t1: t + c.periodMs / 2 }, { foot: 'r', t0: t + c.periodMs / 2, t1: t + c.periodMs });
  }
  // hop: the free foot is up through the whole window
  if (c.kind === 'hop' && n) out.push({ foot: c.side === 'l' ? 'r' : 'l', t0: 0, t1: n * c.periodMs });
  return out;
}
