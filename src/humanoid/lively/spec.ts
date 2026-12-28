// Liveliness pass, System 0, compile-time half: turn the decision model's discrete picks (LivelyProfile: stance, head
// tilt, emotion intensity, wave style, per-run seed; per beat gaze target and weight shift) into a LivelySpec, a
// small JSON schedule stamped on the clip and played at sampling time by ./layer.ts. Browser-safe, pure,
// deterministic given the profile (its seed drives every jitter).
//
// Calibration (docs/blandness-diagnosis.md, real mocap on our skeleton): pelvis rotation p95 ~5 deg, hip joint ~9.5,
// knee ~4, knee |L-R| ~4.7, hips ~2.2 cm over the weight foot, toe-out ~10 deg per foot with ~10 deg L/R difference,
// stagger ~3-5 cm, ~4 foot adjustments per long clip, 0.2-0.5 gaze shifts/s, head roll ~5 deg, head 20-30 deg/s
// while the hands move.
import type { GazeTarget, JointName, LivelyProfile, RootMove, Stance, Vec3, WeightShift } from '../types.js';
import type { Euler } from '../types.js';
import { boneLength, fk } from '../skeleton.js';
import { mulberry32 } from '../personality/apply.js';

// ---------- calibrated constants ----------
/** Hips over the weight foot (m) at full weight (|w| = 1). Real: 2.2 cm median, up to ~5 cm in a hip-out stance. */
export const HIP_SHIFT_M = 0.026;
/**
 * Pelvis roll (deg) at full weight: the weight hip rises. Real pelvis roll p95 3.3-3.7 deg, but every degree of drop
 * on the free side has to be taken up by the free knee (two-bone geometry: ~1.5 deg roll already gives a ~6 deg knee
 * |L-R|, real 3-5), so the static roll stays small; re-plants (|w| > 1) and weight beats add transient roll.
 */
export const PELVIS_ROLL_DEG = 1.8;
/** Pelvis yaw (deg) at full weight: the free hip comes forward (costs no leg length). */
export const PELVIS_YAW_DEG = 4;
/**
 * Body facing (docs/gen-bench.md "Facing"): under a lively stance the whole body (pelvis, trunk, head) turns on the
 * planted feet, the legs solved by the stance IK so the feet stay put. Real standing takes change their facing
 * (pelvis + shoulder axes) at ~6-8 deg/s (motionlib stationary takes, smoothed: median 6.4; a bow 1.7, a call 9,
 * an angry bye 13); our standing clips kept it at 0-3 deg/s: the root never turned off a turn beat and the pelvis
 * yaw of a weight shift was countered by the spine, so every gesture was made square to the camera.
 *   FACE_GAZE       share of the gaze target's yaw the body turns (after the head; up to FACE_GAZE_MAX deg)
 *   FACE_WEIGHT_DEG facing turn at full weight (the free hip forward takes the whole stance round a little)
 *   FACE_LAG_MS / FACE_SLOW  the body starts this long after the gaze and turns this many times slower
 * HUMANOID_FACING=0 restores the square stance (read when the spec is built: LivelySpec.face).
 */
export const FACE_GAZE = 0.3, FACE_GAZE_MAX = 14, FACE_WEIGHT_DEG = 3, FACE_LAG_MS = 180, FACE_SLOW = 2.2;
/**
 * The body faces the work: a hand forward of its shoulder brings that shoulder forward (FACE_REACH deg per m of the
 * right hand's forward reach minus the left's), a hand out to a side turns the body toward it (FACE_SIDE deg per m of
 * the hands' summed sideways offset); symmetric arms cancel. From the keyed arms FACE_LAG_MS earlier, averaged over
 * FACE_TAPS_MS, capped at FACE_MAX in all. The pelvis takes FACE_PELVIS of the turn (the root, on the planted feet), the
 * spine and chest the rest (real reaches turn the shoulders more than the hips).
 */
export const FACE_REACH = 24, FACE_SIDE = 14, FACE_MAX = 16, FACE_PELVIS = 0.6;
export const FACE_TAPS_MS = [-140, 0, 140] as const;
export const facingOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_FACING !== '0';
/**
 * Move from the hips (docs/gen-bench.md "Gap analysis"): under a standing lively stance on a generic clip, the pelvis
 * tips with the trunk: it takes HIP_LEAD.pitch of the keyed trunk's (spine + chest) pitch, out of the spine joint first,
 * then the chest (the trunk's sum stays as keyed); the stance IK solves the legs onto the planted feet and the hips go
 * back over the heels as the pelvis tips forward (forward as it tips back). Our library trunks bend at the spine joints
 * only (lean_forward spine 14 / chest 10, bow 42 / 12, hunch 24 / 29, the pelvis level): over the bench clips spine +
 * chest moved 20 deg (window p95) against the pelvis's 4 (spine / pelvis 4.2); real takes move them about equally (8.9
 * / 9.2, ratio 0.8): people lean, bow and hunch from the hips.
 *   pitch  share of the trunk's pitch the pelvis takes (up to maxDeg)
 *   yaw    the same for its twist: 0. At 0.4 (the pelvis turning with a twist) realism rose more (+0.021 against +0.013)
 *          but the blind pairwise preferred the waist twist (natural 4 / 5 / 43 over three sets of pairs)
 *   backM  hips travel back (m) per radian of pelvis tilt forward
 * Opt-in, HUMANOID_HIP_LEAD=1 (read when the clip is compiled: LivelySpec.stance.hipLead). Realism rose (+0.013 +-
 * 0.003 tune, +0.012 +- 0.003 confirm) and by eye bows and hunches hinge at the hips, but the blind pairwise did not
 * agree across sets (natural 4 / 1 tune, 2 / 4 confirm), matchesPrompt fell on the confirm set (-0.025 +- 0.010) and the
 * sweep had one new hard fail (an arm through the torso).
 */
export const HIP_LEAD = { pitch: 0.4, yaw: 0, maxDeg: 20, backM: 0.12 } as const;
/**
 * Per-part transition timing (sample.ts PartTime, docs/gen-bench.md "Part timing"): on a generic clip the trunk joints
 * are sampled through a Gaussian of PART_SIGMA[j] ms centred PART_SHIFT[j] ms after their overlap-lag time, so the
 * heavy parts take longer over a move than the hands, and the higher up the chain the later they land. Hips and legs
 * keep the keys (they carry the feet), the arms too (the wrists already move like real ones). Trunk-led head moves
 * 533 -> 600 ms (median, tune set); blind pairwise natural 4 / 2 / 34 (tune) and 6 / 1 / 33 (confirm), matchesPrompt
 * and videoIntent flat. On by default; HUMANOID_PART_TIME=0 restores the keys' times (read when the clip is compiled:
 * LivelySpec.partTime).
 */
export const PART_SIGMA: Partial<Record<JointName, number>> = { spine: 75, chest: 85, neck: 95, head: 105 };
export const PART_SHIFT: Partial<Record<JointName, number>> = { spine: 0, chest: 10, neck: 20, head: 30 };
export const partTimeOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_PART_TIME !== '0';
export const hipLeadOn = (): boolean => { const v = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_HIP_LEAD; return v === '1' || v === '2'; };
/**
 * HUMANOID_HIP_LEAD=2: the gated variant (LivelySpec.stance.hipLeadV): HIP_LEAD_V.share of the pitch past HIP_LEAD_V.min
 * deg only, so small leans stay in the spine (both variants let go near a folded arm). Opt-in: realism +0.008 +- 0.002
 * but blind pairwise natural 0 / 3 / 37 and matchesPrompt -0.011 +- 0.007 on the tuning set.
 */
export const HIP_LEAD_V = { share: 0.4, min: 10 } as const;
export const hipLeadV = (): { share: number; min: number } | undefined => (envOf('HUMANOID_HIP_LEAD') === '2' ? { share: Number(envOf('HUMANOID_HIP_LEAD_SHARE') ?? HIP_LEAD_V.share), min: Number(envOf('HUMANOID_HIP_LEAD_MIN') ?? HIP_LEAD_V.min) } : undefined);
function envOf(k: string): string | undefined { return (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[k]; }
/**
 * Hold life (docs/gen-bench.md "Pose calibration"): real standing hips never stop moving up and down (hips speed p10
 * 0.0044 m/s, the same smoothed; our holds 0.0012: the soft knee is a constant). Under HUMANOID_HOLD_BOB=1 the hips
 * sink slowly between 0 and HOLD_BOB.m below the stance's height (three seeded sines, HOLD_BOB.periods ms) and the
 * stance's leg solve bends the knees to it over the planted feet.
 */
export const HOLD_BOB = { m: 0.008, periods: [4300, 1900, 7100] } as const;
export const holdBobOn = (): boolean => envOf('HUMANOID_HOLD_BOB') === '1';
export function holdBob(seed: number): { m: number; waves: [number, number, number][] } {
  const rnd = livelyRng(seed, 11);
  const raw = HOLD_BOB.periods.map((P, k) => [r6((2 * Math.PI) / (P * (0.85 + 0.3 * rnd()))), r3(2 * Math.PI * rnd()), k === 0 ? 1 : 0.6 / k] as [number, number, number]);
  const norm = raw.reduce((a, x) => a + x[2], 0);
  return { m: HOLD_BOB.m, waves: raw.map(([w, ph, a]) => [w, ph, r3(a / norm)] as [number, number, number]) };
}
/** The hips' sink (m, 0 .. m) at t. */
export function bobAt(b: { m: number; waves: [number, number, number][] }, t: number): number {
  return b.m * (0.5 + 0.5 * b.waves.reduce((a, [w, ph, k]) => a + k * Math.sin(w * t + ph), 0));
}
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
/** Pelvis roll at full weight under HUMANOID_PELVIS_ROLL=1 (deg; PELVIS_ROLL_DEG otherwise; opt-in, docs/gen-bench.md "Part timing"). */
export const PELVIS_ROLL_UP = 3.0;
export const pelvisRollOn = (): boolean => envOf('HUMANOID_PELVIS_ROLL') === '1';
/**
 * Feet off the line (docs/gen-bench.md "Gap analysis"): a square or wide lively stance on a generic clip stands one
 * foot (seeded) STAGGER_M[0] ahead and the other STAGGER_M[1] back (x 0.8-1.2), as the other stances already do. Our
 * square stances stood the ankles 1.4 cm apart fore / aft (median over standing frames), wide ones 2.3; real takes
 * 6.7 (staggered stance 5.3). Opt-in (HUMANOID_STANCE_STAGGER=1, read when the clip is compiled:
 * LivelySpec.stance.stagger): realism and the blind pairwise saw no difference (natural 1 / 1 / 14 on the tuning set).
 */
export const STAGGER_M = [0.025, 0.015] as const;
export const staggerOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_STANCE_STAGGER === '1';
/** The stagger for a stance (forward offsets, m), or undefined for the stances that place their feet apart already. */
export function stanceStagger(stance: Stance, seed: number): { l: number; r: number } | undefined {
  if (stance !== 'square' && stance !== 'wide') return undefined;
  const rnd = livelyRng(seed, 9);
  const front = rnd() < 0.5 ? 'l' : 'r';
  const j = () => 0.8 + 0.4 * rnd();
  const f = r3(STAGGER_M[0] * j()), b = r3(-STAGGER_M[1] * j());
  return front === 'l' ? { l: f, r: b } : { l: b, r: f };
}
/** Weight-leg knee (deg): soft, never locked. The free knee follows from the IK (real |L-R| ~4.7 deg). */
export const WEIGHT_KNEE_DEG = 5;
/** Fore/aft hips travel (m) for a forward / back weight shift. Real hips fore/aft over the feet: 5.4 cm range. */
export const HIP_FWD_M = 0.03;
/** Idle weight-shift multiplier under a lively stance (the prototype used 2.5). */
export const LIVELY_IDLE_SHIFT = 2;
/** Re-plant: one per this much standing hold (ms), when the hold is at least REPLANT_MIN_MS. */
export const REPLANT_EVERY_MS = 3000;
export const REPLANT_MIN_MS = 2200;
/** Foot lift (m) during a re-plant step (clears the 2 cm "planted" band of Tier 1 foot_sliding). */
export const REPLANT_LIFT_M = 0.045;
/** Weight (in units of HIP_SHIFT_M) on the stance foot while the other foot re-plants: hips ~6 cm over it. */
export const REPLANT_LOAD = 2.3;

/** Glances in gaze holds longer than this (ms); one per GLANCE_EVERY_MS. */
export const GLANCE_MIN_MS = 1900;
export const GLANCE_EVERY_MS = 2300;
/** Share of a glance the head follows (the eyes do the rest): real gaze shifts ~1 head burst per clip. */
export const GLANCE_HEAD = 0.4;
/** Head pitch steering weight for targets other than down / up (the pose's own head carriage keeps the rest). */
export const GAZE_PITCH_W = 0.4;
/**
 * Head turn (gaze shift) duration (ms) = clamp(LOOK_TURN_MS[0] + LOOK_TURN_MS[1] * amplitude deg, ..[2], ..[3]) when a
 * look beat's own head turn is the target. Real head movements in gaze shifts: ~300 ms for 40 deg, ~500 ms for 120 deg,
 * peak 200-500 deg/s (min-jerk peak = 1.875 amp / dur: 65 deg -> 380 ms, 320 deg/s; 130 deg -> 560 ms, 430 deg/s).
 */
export const LOOK_TURN_MS = [200, 2.8, 240, 680] as const;
/**
 * Trunk follow on a look beat's turn: spine + chest take this share of the look beyond the trunk's own turn (max deg),
 * LOOK_TRUNK_LAG_MS after the head and LOOK_TRUNK_SLOW x its duration. Real gaze shifts: the trunk adds ~10-20% of a
 * large head turn, starting ~100-150 ms after the head.
 */
export const LOOK_TRUNK = 0.18, LOOK_TRUNK_MAX = 14, LOOK_TRUNK_LAG_MS = 120, LOOK_TRUNK_SLOW = 1.6;
/**
 * Scan beats (the action looks around / scans / searches): fixations held SCAN_HOLD_MS (real scan fixations 300-800 ms)
 * with head turns of SCAN_STEP_DEG between them, +-SCAN_PITCH_DEG of pitch; the last one ends SCAN_TAIL_MS before the
 * next beat's look.
 */
export const SCAN_HOLD_MS = [380, 680] as const;
export const SCAN_STEP_DEG = [24, 38] as const;
export const SCAN_PITCH_DEG = 5;
export const SCAN_TAIL_MS = 80;
/** Head pitch (deg, root frame, + = down) held while a scan beat searches the ground (real: ~35-55 deg standing). */
export const SCAN_GROUND_PITCH = 40;
/** A beat that scans: its action text (or a looking-around prompt on a beat whose head turns away). */
export const SCAN_RE = /\b(?:look(?:s|ing)? (?:around|about)|glanc(?:e|es|ing) around|scan(?:s|ning)?|search(?:es|ing)?|survey(?:s|ing)?|side[ -]to[ -]side|peer(?:s|ing)? around|dart(?:s|ing)? (?:the |a )?(?:look|glance|eyes|head)s? around)\b/i;
export const SCAN_PROMPT_RE = /\b(?:look(?:s|ing)? (?:around|about)|glanc(?:e|es|ing) around|scan(?:s|ning)?|search(?:es|ing)?|survey(?:s|ing)?)\b/i;
/** A beat's head pose turning at least this far (deg, neck + head yaw) is a look: the gaze target takes it over. */
export const LOOK_MIN_DEG = 25;
/** Head roll (deg) per head-tilt option. Real head roll |deg| ~5. */
export const HEAD_TILT_DEG = { level: 2.6, slight: 4.6, marked: 7 } as const;
/** Emotion-intensity factors on the stock slump (spine) and look_down (head) poses: slump ~11/20/25 deg, head ~14/26/32. */
export const INTENSITY_FACTOR = { subtle: { spine: 0.45, head: 0.4 }, clear: { spine: 0.8, head: 0.75 }, strong: { spine: 1, head: 0.95 } } as const;
/**
 * Relaxed arm defaults on a hanging arm: elbow +12 deg (10 -> ~22, real 22.5-27); the upper arm hangs a little behind
 * vertical and out (so the hand stays beside the thigh, not in front of it); a wrist break (flex, deviation).
 */
export const RELAX = { elbow: 12, shoulderX: 6, shoulderZ: 2, wristX: -9, wristZ: 6, gestureWrist: 0.6 } as const;
/** Wrist follow-through: damped spring (natural frequency Hz, damping ratio, gain), offset clamp (deg). */
export const FOLLOW = { hz: 3.4, zeta: 0.32, gain: 1.4, maxDeg: 12 } as const;
/** Per-run timing jitter (fraction) on script holds and moves, and a per-run tempo (all moves) and pre-roll. */
export const HOLD_JITTER = 0.3;
export const MOVE_JITTER = 0.07;
export const RUN_TEMPO_JITTER = 0.12;
export const PRE_ROLL_MS = 250;
/**
 * Per-run pose variation (deg, uniform +-) on the parts a beat moves: the same intended gesture never lands on the
 * identical pose twice (real takes of one action differ by ~19 deg; the library keys are exact).
 */
/** Per-run carriage ranges (deg): hanging arms forward/back, out, elbow; trunk lean fwd/side; head pitch/yaw. */
export const POSTURE_VARIATION = { armX: 7, armZ: 6, elbow: 12, lean: [3, 2.5], head: [4, 5] } as const;
export const POSE_VARIATION = { shoulder: [9, 6, 7], elbow: 10, wrist: [8, 4, 6], spine: 2.5, neck: [3, 5, 2] } as const;

// ---------- spec (JSON, stamped on the clip) ----------
export interface FootPlace { dx: number; dz: number; yaw: number }
export interface LivelySpec {
  seed: number;
  stance: {
    /** Gate keyframes [tMs, 0..1] (smoothstep between): the stance layer is on where the legs stand. */
    gate: [number, number][];
    /** Initial foot placement (character frame offsets, m; toe-out deg, + = outward) and weight state. */
    feet0: { l: FootPlace; r: FootPlace };
    w0: number; f0: number;
    /** Weight transitions: from tMs over durMs to lateral weight w (-1 right .. +1 left) and fore/aft f (-1 .. 1). */
    weight: { t: number; dur: number; w: number; f: number }[];
    /** Foot re-plants: side steps to a new placement over durMs with a lift. */
    steps: { t: number; dur: number; side: 'l' | 'r'; to: FootPlace }[];
    /** Soft knee of the weight leg (deg). */
    knee: number;
    /**
     * Foot hand-off inside walks (absent = the foot placement fades with the gate, as before): within a `win` window the
     * placement of foot l / r scales by its own track (gate keyframes), which changes only while that foot swings.
     */
    handoff?: {
      win: [number, number][]; l: [number, number][]; r: [number, number][];
      /**
       * Stepping turns (docs/turnkneel.md): window `i` turns the body from yaw y0 to y1, so each foot's placement is
       * offset in the frame of the heading it is planted under (y0 until its first swing, y1 after its last; blended
       * between) instead of the turning root's, which circled a planted foot round the floor.
       */
      turn?: { i: number; y0: number; y1: number; l: [number, number]; r: [number, number] }[];
    };
    hipShift: number;
    /** Move from the hips (HIP_LEAD): absent = the spine-only trunk (the default, older specs, staged clips). */
    hipLead?: 1;
    /** HIP_LEAD variant (HUMANOID_HIP_LEAD=2): the share, the trunk pitch (deg) below which the pelvis stays level, and the arm gate. */
    hipLeadV?: { share: number; min: number };
    /** Pelvis roll (deg) at full weight in place of PELVIS_ROLL_DEG (HUMANOID_PELVIS_ROLL=1: PELVIS_ROLL_UP). Absent = PELVIS_ROLL_DEG. */
    roll?: number;
    /** Feet off the line (STAGGER_M, opt-in): forward offset (m) of each foot's placement. Absent = side by side. */
    stagger?: { l: number; r: number };
    /** Pose calibration (posecal.ts, HUMANOID_POSE_CAL): the trunk's pitch split with the pelvis and / or the head's
     *  between the neck and head as real takes carry them. Absent = as authored (older specs, staged clips). */
    poseCal?: 1 | 'trunk' | 'head';
    /** Hold life (HOLD_BOB, HUMANOID_HOLD_BOB=1): the hips' slow sink (m) over the stance's height, sines [rad/ms, phase, weight]. Absent = none. */
    bob?: { m: number; waves: [number, number, number][] };
    /** Body weight (body.ts: HUMANOID_COUNTER, HUMANOID_KNEE_GIVE, HUMANOID_HIP_TURN): the hips and knees carry the upper body's moves. Absent = none. */
    body?: import('./body.js').BodySpec;
  };
  gaze: {
    /** Gaze segments: from tMs the head turns (over durMs, minimum jerk) to the target, root frame deg (+yaw = left, +pitch = down). */
    /** Head targets; `ey`/`ep` = a different eye target (glances: the eyes go all the way, the head only part). */
    /**
     * `pw` = pitch steering weight (absent = `w`): only an explicit down / up gaze takes the head's pitch over; other
     * targets steer the yaw and leave most of the pose's own head carriage (a shy, proud or tired head stays so).
     */
    /**
     * `own` = the target is the beat pose's own head turn (a look_left / look_right head, a twist): the layer may steer
     * the head all the way there (it only brings the turn forward in time, head first), not just the +-45 deg a gaze
     * target gets on top of the pose. `wide` = the beat right after such a look: the gaze leaves the look ahead of the
     * keys (still turned the old way), so it keeps the wide steering range (no snap back toward the old look).
     */
    segs: { t: number; dur: number; viewer?: boolean; yaw: number; pitch: number; w: number; pw?: number; vdir?: 1 | -1; ey?: number; ep?: number; own?: 1; wide?: 1 }[];
    /** Head roll bias (deg, signed: + tilts toward the character's right). */
    tilt: number;
  };
  /** loaded: windows (ms) where an arm carries a load (carry.ts): no relax / follow-through on it (it hangs straight and still). */
  arms: { relax: boolean; follow: boolean; loaded?: { side: 'l' | 'r'; t0: number; t1: number }[] };
  /**
   * Per-run carriage (deg, constant over the clip): how this take stands. Free-hanging arms [shoulder x, shoulder z
   * (out), extra elbow flex], a trunk lean [x, z] and a head set [x, y] on top of the gaze. Not motion: "stands still"
   * stays still. Absent on older specs.
   */
  posture?: { arm: { l: [number, number, number]; r: [number, number, number] }; lean: [number, number]; head: [number, number] };
  /** Clamp only the layer's own push: joints already outside the limits stay (video clips). Absent = clamp to the limits. */
  keepRange?: boolean;
  /** Body facing on (FACE_* above): set at build time unless HUMANOID_FACING=0. Absent (older specs) = the square stance. */
  face?: 1;
  /** Per-part transition timing (PART_SIGMA, sample.ts PartTime): absent = every joint on the keys' times. */
  partTime?: { sigma: Partial<Record<JointName, number>>; shift: Partial<Record<JointName, number>>; off: [number, number][] };
}

export interface LivelyBeatInfo {
  beatIndex: number;
  /** Transition start, arrival, end of the beat (after hold / return). */
  t0: number; moveEnd: number; endT: number;
  gaze?: GazeTarget; weight?: WeightShift;
  legs: string; head: string; root: RootMove;
  gait: boolean; airborne: boolean;
  /** The beat's key pose (for hand directions). */
  target: Record<JointName, Euler>;
  dominant: 'l' | 'r' | null;
  /** Head pose is cyclic (nod/shake): the gaze only steers it lightly. */
  cyclicHead: boolean;
  /** The beat asks for stillness ("stands still", "motionless"): no glances, no re-plants, no weight events. */
  still?: boolean;
  /** The beat looks around / scans / searches (SCAN_RE): its hold becomes a series of fixations. */
  scan?: boolean;
  /** The beat's action is about the ground / floor (a scan there keeps the head down). */
  ground?: boolean;
  /**
   * An in-place leg cycle's window (compile.ts / legcycle.ts: march, run, stomp, foot tap in the hold): the stance
   * is handled as inside a walk (the gate fades out, each foot keeps its placement until its first lift: the foot
   * hand-off, ctx.swings), so the knees lifting do not fade the stance in and out under planted feet.
   */
  cycle?: [number, number];
  /**
   * The beat is a staged seated run (chair.ts) that starts the clip: the stance is off from the clip's start (its
   * standing feet are the chair run's own; fading the stance out under them slid the feet ~5 cm).
   */
  stanceOffFromStart?: boolean;
}

/** Beats that ask for stillness keep only the quiet idle. */
export const STILL_RE = /\b(?:still|motionless|frozen|freezes|statue|at attention|without moving)\b/i;
const inStill = (beats: LivelyBeatInfo[], a: number, e: number) => beats.some((b) => b.still && b.t0 < e && b.endT > a);

// (bounce: the extra vocabulary's knee bounce on planted feet, poses.ts; no old decision names it)
const STANDING_LEGS = new Set(['stand', 'stand_wide', 'bounce']);
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const r3 = (x: number) => Math.round(x * 1000) / 1000 + 0;
const r1 = (x: number) => Math.round(x * 10) / 10 + 0;

/** Seeded streams per concern, so adding a draw in one does not reshuffle the others. */
export function livelyRng(seed: number, stream: number): () => number {
  return mulberry32((seed ^ Math.imul(stream + 1, 0x9e3779b1)) >>> 0);
}

/** Initial feet + weight for a stance (seeded side / magnitudes). */
export function stanceSetup(stance: Stance, seed: number): { feet: { l: FootPlace; r: FootPlace }; w: number; knee: number } {
  const rnd = livelyRng(seed, 1);
  const j = () => 0.8 + 0.4 * rnd(); // +-20% magnitude
  const side = rnd() < 0.5 ? 1 : -1;
  const place = (dx: number, dz: number, yaw: number): FootPlace => ({ dx: r3(dx), dz: r3(dz), yaw: r1(yaw) });
  // dx is outward for each foot (+ = away from the midline)
  switch (stance) {
    case 'hip_out_left':
    case 'hip_out_right': {
      const w = stance === 'hip_out_left' ? 1 : -1;
      const free = w === 1 ? 'r' : 'l';
      const feet = { l: place(0, 0, 5 * j()), r: place(0, 0, 5 * j()) };
      feet[free] = place(0.018 * j(), 0.045 * j(), 14 * j());
      return { feet, w: w * (0.85 + 0.15 * rnd()), knee: WEIGHT_KNEE_DEG };
    }
    case 'staggered': {
      const front = side === 1 ? 'l' : 'r';
      const feet = { l: place(0, 0, 14 * j()), r: place(0, 0, 14 * j()) };
      feet[front] = place(-0.005, 0.06 * j(), 5 * j());
      return { feet, w: (front === 'l' ? -1 : 1) * 0.55, knee: WEIGHT_KNEE_DEG };
    }
    case 'wide':
      return { feet: { l: place(0.035 * j(), 0.01 * (rnd() - 0.5), (side > 0 ? 7 : 14) * j()), r: place(0.035 * j(), 0.01 * (rnd() - 0.5), (side > 0 ? 14 : 7) * j()) }, w: side * 0.2, knee: 5 };
    case 'square':
    default:
      // feet never mirror each other: one turned out more (real toe-out |L-R| ~9-10 deg)
      return { feet: { l: place(0, 0, (side > 0 ? 4 : 11) * j()), r: place(0, 0, (side > 0 ? 11 : 4) * j()) }, w: side * 0.3, knee: WEIGHT_KNEE_DEG };
  }
}

/** Shoulder -> wrist distance of a straight arm (upper arm + forearm, m). */
const ARM_LEN = boneLength('l_elbow') + boneLength('l_wrist');
/** A hand this fraction of ARM_LEN from its shoulder (or farther) is an extended, aimed arm. */
const AIM_EXTENDED = 0.9;
/** How far along an aimed arm the eyes look (m): the pointed-at thing, not the hand. */
const AIM_DIST_M = 4;
const COS30 = Math.cos(Math.PI / 6), COS75 = Math.cos((75 * Math.PI) / 180);

/**
 * The beat pose's own head yaw in gaze terms (the target at which the gaze layer leaves the keyed head as it is: neck +
 * head yaw + 0.8 of the trunk's, see layer.ts applyGaze), or null when the head pose does not turn (< LOOK_MIN_DEG).
 */
export function ownLook(b: Pick<LivelyBeatInfo, 'target'>): number | null {
  const j = b.target;
  const hy = (j.neck?.[1] ?? 0) + (j.head?.[1] ?? 0);
  if (Math.abs(hy) < LOOK_MIN_DEG) return null;
  return hy + 0.8 * trunkYaw(j);
}
/** The beat pose's own head pitch in gaze terms (neck + head + 0.5 of the trunk's, + = down), null below LOOK_MIN_DEG. */
export function ownPitch(b: Pick<LivelyBeatInfo, 'target'>): number | null {
  const j = b.target;
  const hp = (j.neck?.[0] ?? 0) + (j.head?.[0] ?? 0);
  if (Math.abs(hp) < LOOK_MIN_DEG) return null;
  return hp + 0.5 * trunkPitch(j);
}
/** Hips + spine + chest pitch (deg, + = forward) of a pose. */
export function trunkPitch(j: Partial<Record<JointName, Euler>>): number {
  return (j.hips?.[0] ?? 0) + (j.spine?.[0] ?? 0) + (j.chest?.[0] ?? 0);
}
/** Hips + spine + chest yaw (deg) of a pose. */
export function trunkYaw(j: Partial<Record<JointName, Euler>>): number {
  return (j.hips?.[1] ?? 0) + (j.spine?.[1] ?? 0) + (j.chest?.[1] ?? 0);
}

/** Gaze target (root frame yaw/pitch, deg) for a beat. */
export function gazeAngles(b: LivelyBeatInfo, p: LivelyProfile, rnd: () => number): { yaw: number; pitch: number; viewer?: boolean; aimed?: boolean } {
  // aim = true: an extended arm (a point) is aimed at something far away, so the eyes look along the arm, past the
  // hand (docs/point.md); a bent arm keeps the look at the hand itself
  const handDir = (aim = false): { yaw: number; pitch: number; aimed?: boolean } | null => {
    const w = fk(b.target, { x: 0, y: 0, z: 0, yaw: 0 }) as Record<JointName, Vec3>;
    const sides = b.dominant ? [b.dominant] : (['l', 'r'] as const);
    // the hand farther from its hanging position
    let best: Vec3 | null = null, bd = -1, bs: 'l' | 'r' = 'r';
    for (const s of sides) {
      const wr = w[`${s}_wrist`];
      const d = Math.hypot(wr[0] - (s === 'l' ? 0.22 : -0.22), wr[1] - 0.78, wr[2]);
      if (d > bd) { bd = d; best = wr; bs = s; }
    }
    if (!best || bd < 0.15) return null;
    const h = w.head;
    let aimed = false;
    if (aim) {
      const sh = w[`${bs}_shoulder`];
      const ax = best[0] - sh[0], ay = best[1] - sh[1], az = best[2] - sh[2];
      const len = Math.hypot(ax, ay, az);
      // shoulder -> wrist ~0.9 of the arm length or more = extended; ~ARM_LEN for this rig
      if (len >= AIM_EXTENDED * ARM_LEN && ay > -0.5 * len) {
        const k = AIM_DIST_M / len;
        best = [sh[0] + ax * k, sh[1] + ay * k + 0.08, sh[2] + az * k];
        aimed = true;
      }
    }
    const dx = best[0] - h[0], dy = best[1] - h[1] - 0.08, dz = best[2] - h[2];
    let yaw = (Math.atan2(dx, Math.max(0.05, dz)) * 180) / Math.PI;
    const pitch = (Math.atan2(-dy, Math.hypot(dx, dz)) * 180) / Math.PI;
    // a steep aim (pointing up at the sky): the head tips back, it does not swing round toward the arm's azimuth
    // (full turn up to ~30 deg of pitch, none past ~75 deg)
    if (aimed) yaw *= clamp((Math.cos((pitch * Math.PI) / 180) - COS75) / (COS30 - COS75), 0, 1);
    return { yaw: clamp(yaw, -50, 50), pitch: clamp(pitch, -30, 40), ...(aimed ? { aimed: true } : {}) };
  };
  const jit = () => (rnd() - 0.5) * 6;
  switch (b.gaze) {
    case 'active_hand': return handDir() ?? { yaw: jit(), pitch: 14 };
    case 'object': return handDir(true) ?? { yaw: jit(), pitch: 15 };
    case 'action_direction': {
      if (b.root === 'turn_left') return { yaw: 38, pitch: 3 };
      if (b.root === 'turn_right') return { yaw: -38, pitch: 3 };
      if (b.root === 'step_left') return { yaw: 30, pitch: 6 };
      if (b.root === 'step_right') return { yaw: -30, pitch: 6 };
      if (b.root.startsWith('step_') || b.gait) return { yaw: jit() * 0.5, pitch: 9 };
      const h = handDir(true);
      // an aimed arm may lift the look well up (pointing at the sky); a hand-directed look stays near level
      if (h?.aimed) return { yaw: clamp(h.yaw, -40, 40), pitch: clamp(h.pitch, -30, 15), aimed: true };
      return h ? { yaw: clamp(h.yaw, -40, 40), pitch: clamp(h.pitch, -12, 15) } : { yaw: jit(), pitch: 4 };
    }
    case 'down': return { yaw: jit(), pitch: { subtle: 17, clear: 22, strong: 28 }[p.intensity] };
    case 'away_left': return { yaw: 30 + jit(), pitch: 4 };
    case 'away_right': return { yaw: -30 + jit(), pitch: 4 };
    case 'up': return { yaw: jit(), pitch: -22 };
    case 'viewer':
    default: return { yaw: 0, pitch: -1, viewer: true };
  }
}

/**
 * Build the clip's liveliness schedule. `holds` = spans where the character holds still with still legs (compile.ts
 * holdWindows); `gait` = gait windows.
 */
export function scheduleLively(p: LivelyProfile, beats: LivelyBeatInfo[], ctx: { durationMs: number; holds: [number, number][]; gait: [number, number][]; swings?: { win: [number, number]; swings: { foot: 'l' | 'r'; t0: number; t1: number }[]; yaw?: [number, number]; pivots?: { foot: 'l' | 'r'; t0: number; t1: number }[] }[] }): LivelySpec {
  const setup = stanceSetup(p.stance, p.seed);
  // ---- stance gate: on while the legs stand (not walking, not sitting/kneeling/crouching/airborne) ----
  const gate: [number, number][] = [[0, 1]];
  let on = true;
  for (const b of beats) {
    const standing = STANDING_LEGS.has(b.legs) && !b.gait && !b.airborne && b.root !== 'hop';
    if (b.gait || b.cycle) {
      // inside the walk (travelling tolerance): fade out over the first step, back in over the last
      const [w0, w1] = b.cycle ?? [b.t0, b.moveEnd];
      if (on) gate.push([w0, 1], [w0 + 400, 0]);
      // (a sneak's crouched walk, legs 'crouch': the stance stays off after it, as in its crouched beats)
      const legsStand = !(b.gait && b.legs === 'crouch');
      gate.push([Math.max(w0 + 400, w1 - 400), 0], [w1, legsStand ? 1 : 0]);
      on = legsStand;
      continue;
    }
    if (on && !standing && b.stanceOffFromStart && gate.length === 1) { gate[0] = [0, 0]; on = false; }
    else if (on && !standing) { gate.push([b.t0, 1], [b.t0 + 300, 0]); on = false; }
    else if (!on && standing) { gate.push([Math.max(b.t0, b.moveEnd - 300), 0], [b.moveEnd, 1]); on = true; }
  }
  const gateAt = (t: number) => evalGate(gate, t);
  const handoff = ctx.swings?.length ? footHandoff(ctx.swings, gateAt) : undefined;

  // ---- weight: per-beat shifts (hips lead the beat's move), re-plants in long standing holds ----
  const rw = livelyRng(p.seed, 2);
  const weight: LivelySpec['stance']['weight'] = [];
  const steps: LivelySpec['stance']['steps'] = [];
  let w = setup.w, f = 0;
  const feet = { l: { ...setup.feet.l }, r: { ...setup.feet.r } };
  for (const b of beats) {
    if (b.gait || b.cycle) { f = 0; continue; }
    if (b.still) continue;
    const moveT = Math.max(300, b.moveEnd - b.t0);
    const t = Math.max(0, b.t0 - 60 - 60 * rw());
    const dur = Math.round(clamp(0.75 * moveT, 380, 900));
    let nw = w, nf = f;
    if (b.weight === 'left') nw = 0.85 + 0.15 * rw();
    else if (b.weight === 'right') nw = -(0.85 + 0.15 * rw());
    else if (b.weight === 'forward') nf = 0.8 + 0.2 * rw();
    else if (b.weight === 'back') nf = -(0.7 + 0.2 * rw());
    else if (f !== 0) nf = 0;
    if (b.weight !== 'forward' && b.weight !== 'back' && b.weight) nf = 0;
    if (nw !== w || nf !== f) { weight.push({ t: Math.round(t), dur, w: r3(nw), f: r3(nf) }); w = nw; f = nf; }
  }
  // re-plants: in standing holds, the weight goes fully onto one foot, the other foot steps to a new placement
  const rs = livelyRng(p.seed, 3);
  for (const [a, e] of ctx.holds) {
    const len = e - a;
    if (len < REPLANT_MIN_MS) continue;
    const n = Math.max(1, Math.floor(len / REPLANT_EVERY_MS));
    for (let k = 0; k < n; k++) {
      const t0 = Math.round(a + (len * (k + 0.25 + 0.45 * rs())) / n);
      if (t0 + 1400 > e || gateAt(t0) < 0.99 || gateAt(t0 + 1400) < 0.99 || inStill(beats, t0, t0 + 1400)) continue;
      if (weight.some((x) => x.t < t0 + 1400 && x.t + x.dur > t0 - 200)) continue;
      const wNow = weightAt(setup.w, 0, weight, t0).w;
      // step with the currently unloaded foot (or a seeded one when centred)
      const stepSide: 'l' | 'r' = Math.abs(wNow) > 0.15 ? (wNow > 0 ? 'r' : 'l') : rs() < 0.5 ? 'l' : 'r';
      const load = stepSide === 'r' ? 1 : -1;
      const cur = feet[stepSide];
      const to: FootPlace = {
        dx: r3(clamp(cur.dx + (rs() - 0.45) * 0.04, -0.01, 0.05)),
        dz: r3(clamp(cur.dz + (rs() < 0.5 ? 1 : -1) * (0.03 + 0.03 * rs()), -0.04, 0.07)),
        yaw: r1(clamp(cur.yaw + (rs() - 0.5) * 10, 2, 18)),
      };
      // a full transfer (the hips travel ~6 cm, over the stance foot) before the other foot lifts
      weight.push({ t: t0, dur: 420, w: load * REPLANT_LOAD, f: 0 });
      steps.push({ t: t0 + 360, dur: 340, side: stepSide, to });
      feet[stepSide] = to;
      // settle: stay on the loaded foot (hip-out) or come back toward the middle
      const settle = rs() < 0.55 ? load * (0.7 + 0.2 * rs()) : -load * (0.3 + 0.5 * rs());
      weight.push({ t: t0 + 760, dur: 600, w: r3(settle), f: 0 });
    }
  }
  weight.sort((x, y) => x.t - y.t);

  // ---- gaze: per-beat targets (the head leads the beat's move by 100-200 ms), glances in long holds ----
  const rg = livelyRng(p.seed, 4);
  const segs: LivelySpec['gaze']['segs'] = [{ t: 0, dur: 1, yaw: 0, pitch: -1, viewer: true, w: 0.85, pw: GAZE_PITCH_W }];
  let prev = { yaw: 0, pitch: -1 };
  const scanBeats: { seg: number; end: number }[] = [];
  for (const b of beats) {
    if (!b.gaze) continue;
    const a = gazeAngles(b, p, rg);
    const lead = 100 + 100 * rg();
    const t = Math.max(segs.length === 1 ? 1 : segs[segs.length - 1].t + 250, Math.round(b.t0 - lead));
    // a look beat (the head pose itself turns the head, e.g. look_left with an away_left gaze): the target is the pose's
    // own turn when it goes further that way, so the gaze no longer pulls a 65 deg look back to ~30 deg; the head gets
    // there first (gaze lead, a head-saccade-fast turn), the chest follows on the keys
    // an away look over a trunk already twisted that way: the head turns the gaze's own amount on top of the twist
    // (a 30 deg target over a 34 deg twist left the head counter-rotated, facing the chest's way)
    const tw = trunkYaw(b.target);
    const own = ownLook(b) ?? ((b.gaze === 'away_left' || b.gaze === 'away_right') && Math.sign(tw) === Math.sign(a.yaw) && Math.abs(tw) >= 10 ? a.yaw + 0.8 * tw : null);
    // searching the ground: the head stays well down through the scan (a plain down gaze is a shy / thoughtful ~20 deg)
    // (also a scan of "the ground" / "the floor" whose gaze pick was the hand or the action direction)
    const ground = b.scan && (b.gaze === 'down' || (!!b.ground && b.gaze !== 'up' && b.gaze !== 'viewer'));
    if (ground) a.pitch = Math.max(a.pitch, SCAN_GROUND_PITCH);
    // only an explicit look away (away_left / away_right): a hand-directed or viewer gaze keeps steering the head as before
    const away = b.gaze === 'away_left' || b.gaze === 'away_right';
    const mine = away && own !== null && !a.viewer && !b.cyclicHead && Math.sign(own) === Math.sign(a.yaw) && Math.abs(own) > Math.abs(a.yaw);
    if (mine) a.yaw = own;
    // likewise an up / down gaze over a look_up / look_down head: the target is the pose's own tilt when it goes
    // further, so the head tips there in one gaze-led move instead of stopping at ~22 deg and finishing on the keys
    // (not over a trunk bent forward, a bow or a slump: there the trunk carries the drop and the head goes with it)
    const ownP = (b.gaze === 'up' || b.gaze === 'down') && trunkPitch(b.target) < 15 ? ownPitch(b) : null;
    const mineP = ownP !== null && !b.cyclicHead && Math.sign(ownP) === Math.sign(a.pitch) && Math.abs(ownP) > Math.abs(a.pitch);
    if (mineP) a.pitch = ownP;
    const big = Math.hypot(a.yaw - prev.yaw, a.pitch - prev.pitch);
    const dur = Math.round(mine || mineP ? clamp(LOOK_TURN_MS[0] + LOOK_TURN_MS[1] * big, LOOK_TURN_MS[2], LOOK_TURN_MS[3]) : clamp(170 + 2.4 * big, 180, 330));
    // a look beat's own turn is steered fully (its target is the keyed pose itself: only the timing changes)
    const wt = b.cyclicHead ? 0.3 : mine ? 1 : 0.85;
    // an aimed gaze (along a pointing arm) also takes the head's pitch over, so a lean does not tip the look to the floor
    const pw = b.gaze === 'down' || b.gaze === 'up' || a.aimed || ground ? wt : Math.min(wt, GAZE_PITCH_W);
    // down / up only push further that way: a head the pose (or the character) already drops deeper keeps its drop
    // (an aim well above level, e.g. pointing at the sky, counts as an up gaze: a look_up head keeps its own tilt)
    const vdir = b.gaze === 'down' || ground ? 1 : b.gaze === 'up' || (a.aimed && a.pitch < -10) ? -1 : 0;
    segs.push({ t, dur, yaw: r1(a.yaw), pitch: r1(a.pitch), w: wt, pw, ...(vdir ? { vdir } : {}), ...(a.viewer ? { viewer: true } : {}), ...(mine ? { own: 1 as const } : segs[segs.length - 1].own ? { wide: 1 as const } : {}) });
    if (b.scan && !b.still && !b.cyclicHead) scanBeats.push({ seg: segs.length - 1, end: b.endT });
    prev = a;
  }
  // scans: a looking-around / searching beat holds a series of fixations (head-led quick turns, real holds), not one
  // look (and not a sine wave). Own rng stream: clips without scan beats keep every other draw.
  const rsc = livelyRng(p.seed, 6);
  const fixations: typeof segs = [];
  for (const { seg, end } of scanBeats) {
    const s = segs[seg];
    const stop = Math.min(end, seg + 1 < segs.length ? segs[seg + 1].t : ctx.durationMs) - SCAN_TAIL_MS;
    const base = s.viewer ? 0 : s.yaw;
    const side = Math.abs(base) >= LOOK_MIN_DEG ? -Math.sign(base) : rsc() < 0.5 ? 1 : -1;
    let t = s.t + s.dur, cur = { yaw: base, pitch: s.pitch }, k = 0;
    for (;;) {
      const hold = SCAN_HOLD_MS[0] + (SCAN_HOLD_MS[1] - SCAN_HOLD_MS[0]) * rsc();
      const amp = SCAN_STEP_DEG[0] + (SCAN_STEP_DEG[1] - SCAN_STEP_DEG[0]) * rsc();
      // a side look sweeps back toward the middle and out again; a look ahead / down sweeps across to either side
      const yaw = Math.abs(base) >= LOOK_MIN_DEG ? (k % 2 === 0 ? base + side * amp : base + Math.sign(base) * 4 * rsc()) : (k % 2 === 0 ? 1 : -1) * side * amp;
      const pitch = s.pitch + (rsc() - 0.5) * 2 * SCAN_PITCH_DEG;
      const dur = Math.round(clamp(LOOK_TURN_MS[0] + LOOK_TURN_MS[1] * Math.hypot(yaw - cur.yaw, pitch - cur.pitch), LOOK_TURN_MS[2], LOOK_TURN_MS[3]));
      const start = Math.round(t + hold);
      if (start + dur + SCAN_HOLD_MS[0] > stop) break;
      fixations.push({ t: start, dur, yaw: r1(yaw), pitch: r1(pitch), w: s.w, ...(s.pw !== undefined ? { pw: s.pw } : {}), ...(s.vdir ? { vdir: s.vdir } : {}), ...(s.own ? { own: s.own } : {}), ...(s.wide ? { wide: s.wide } : {}) });
      t = start + dur;
      cur = { yaw, pitch };
      k++;
    }
  }
  segs.push(...fixations);
  segs.sort((x, y) => x.t - y.t);
  // glances: away and back inside long stretches of one target (not while watching a hand or nodding/shaking)
  const glances: typeof segs = [];
  let side = rg() < 0.5 ? 1 : -1;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const end = i + 1 < segs.length ? segs[i + 1].t : ctx.durationMs;
    const span = end - (s.t + s.dur);
    if (span < GLANCE_MIN_MS || s.w < 0.5) continue;
    const isHand = beats.some((b) => b.gaze === 'active_hand' && Math.abs(b.t0 - s.t) < 260);
    if (isHand) continue;
    const n = Math.max(1, Math.floor((span - 600) / GLANCE_EVERY_MS));
    for (let k = 0; k < n; k++) {
      const start = Math.round(s.t + s.dur + (span * (k + 0.2 + 0.35 * rg())) / n);
      const hold = Math.round(420 + 380 * rg());
      if (start + hold + 300 > end - 150 || inStill(beats, start, start + hold + 260)) continue;
      const down = s.pitch > 12;
      // eyes-led glance: the eyes jump all the way, the head turns only GLANCE_HEAD of it, slowly (a glance, not a look)
      const ey = s.viewer ? side * (12 + 7 * rg()) : s.yaw + side * (10 + 7 * rg()), ep = down ? s.pitch - 12 : s.pitch + (rg() - 0.4) * 7;
      const base = s.viewer ? 0 : s.yaw;
      const g = { t: start, dur: 330, yaw: r1(base + GLANCE_HEAD * (ey - base)), pitch: r1(s.pitch + GLANCE_HEAD * (ep - s.pitch)), w: s.w, ...(s.pw !== undefined ? { pw: s.pw } : {}), ey: r1(ey), ep: r1(ep), ...(s.vdir ? { vdir: s.vdir } : {}), ...(s.own ? { own: s.own } : {}), ...(s.wide ? { wide: s.wide } : {}) };
      glances.push(g, { t: start + hold, dur: 420, yaw: s.yaw, pitch: s.pitch, w: s.w, ...(s.pw !== undefined ? { pw: s.pw } : {}), ...(s.vdir ? { vdir: s.vdir } : {}), ...(s.viewer ? { viewer: true } : {}), ...(s.own ? { own: s.own } : {}), ...(s.wide ? { wide: s.wide } : {}) });
      side = -side;
    }
  }
  segs.push(...glances);
  segs.sort((x, y) => x.t - y.t);
  // head roll bias per character
  const rt = livelyRng(p.seed, 5);
  const tilt = r1((rt() < 0.5 ? 1 : -1) * HEAD_TILT_DEG[p.headTilt] * (0.85 + 0.3 * rt()));
  return {
    seed: p.seed,
    stance: { gate, feet0: setup.feet, w0: r3(setup.w), f0: 0, weight, steps, knee: setup.knee, hipShift: HIP_SHIFT_M, ...(handoff ? { handoff } : {}) },
    gaze: { segs, tilt },
    arms: { relax: true, follow: true },
    posture: postureOf(p.seed),
    ...(facingOn() ? { face: 1 as const } : {}),
  };
}

/** Per-run carriage (see LivelySpec.posture), uniform within POSTURE_VARIATION. */
export function postureOf(seed: number): NonNullable<LivelySpec['posture']> {
  const r = livelyRng(seed, 12);
  const u = (a: number) => r1(a * (2 * r() - 1));
  const V = POSTURE_VARIATION;
  const arm = (): [number, number, number] => [u(V.armX), r1(V.armZ * r()), r1(V.elbow * r())];
  return { arm: { l: arm(), r: arm() }, lean: [u(V.lean[0]), u(V.lean[1])], head: [u(V.head[0]), u(V.head[1])] };
}

const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
/** Minimum-jerk ease (0..1). */
export const mj = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * x * (10 + x * (-15 + 6 * x)));

/** Gate value at t from [t, v] keyframes (smoothstep between consecutive keyframes). */
/**
 * Per-foot placement tracks for walks: the foot keeps the stance placement (the gate's value at the walk start) until
 * its first swing, loses it during that swing, and gets it back (the gate's value at the walk end) during its last
 * swing. A foot with one swing goes straight from the start value to the end value during it.
 */
export function footHandoff(wins: { win: [number, number]; swings: { foot: 'l' | 'r'; t0: number; t1: number }[]; yaw?: [number, number]; pivots?: { foot: 'l' | 'r'; t0: number; t1: number }[] }[], gateAt: (t: number) => number): NonNullable<LivelySpec['stance']['handoff']> {
  const out: NonNullable<LivelySpec['stance']['handoff']> = { win: [], l: [], r: [] };
  for (const { win: [w0, w1], swings, yaw, pivots } of wins) {
    if (yaw && Math.abs(yaw[1] - yaw[0]) > 1e-6) {
      const span = (side: 'l' | 'r'): [number, number] => { const sw = swings.filter((s) => s.foot === side); return sw.length ? [sw[0].t0, sw[sw.length - 1].t1] : [w0, w1]; };
      (out.turn ??= []).push({ i: out.win.length, y0: yaw[0], y1: yaw[1], l: span('l'), r: span('r') });
    }
    out.win.push([w0, w1]);
    const a = gateAt(w0), b = gateAt(w1);
    for (const side of ['l', 'r'] as const) {
      const sw = swings.filter((s) => s.foot === side);
      const tr = out[side];
      tr.push([w0, a]);
      // a stepping turn: a foot that pivots before its first swing loses its placement during that pivot (the root
      // keeps its visible toe put, compile.ts holdTurnPivots), so it does not drag an offset foot off the floor
      const pv = pivots?.find((p) => p.foot === side && (!sw.length || p.t1 <= sw[0].t0));
      if (pv && sw.length) { const l = sw[sw.length - 1]; tr.push([pv.t0, a], [pv.t1, 0], [l.t0, 0], [l.t1, b]); }
      else if (sw.length >= 2) { const f = sw[0], l = sw[sw.length - 1]; tr.push([f.t0, a], [f.t1, 0], [l.t0, 0], [l.t1, b]); }
      else if (sw.length === 1) tr.push([sw[0].t0, a], [sw[0].t1, b]);
      tr.push([w1, b]);
    }
  }
  return out;
}

export function evalGate(g: [number, number][], t: number): number {
  if (!g.length) return 0;
  if (t <= g[0][0]) return g[0][1];
  for (let i = 0; i + 1 < g.length; i++) {
    const [ta, va] = g[i], [tb, vb] = g[i + 1];
    if (t < tb) return tb > ta ? va + (vb - va) * ss((t - ta) / (tb - ta)) : vb;
  }
  return g[g.length - 1][1];
}

/** Weight state at t. */
export function weightAt(w0: number, f0: number, ev: { t: number; dur: number; w: number; f: number }[], t: number): { w: number; f: number } {
  let w = w0, f = f0;
  for (const e of ev) {
    if (t <= e.t) break;
    const u = mj((t - e.t) / Math.max(1, e.dur));
    w += (e.w - w) * u;
    f += (e.f - f) * u;
  }
  return { w, f };
}
