// System 0 compiler: SequenceDecision (per-beat pose picks) -> HumanoidClip (full-body joint keyframes).
// Pure and deterministic; browser-safe (three's math classes only).

import { coherentAimDecision, levelAimedArms } from './aim.js';
import { uprightShrugDecision } from './shrug.js';
import { easeClassOf, moveEasing, type EaseMode } from './ease.js';
import { Quaternion, Vector3 } from 'three';
import {
  BODY_PARTS, JOINTS,
  type BeatDecision, type BeatEasing, type BodyPart, type Euler, type HumanoidClip, type PoseKey,
  type JointName, type LeadPart, type OverheadCircle, type RootMove, type RootTransform, type SequenceDecision,
} from './types.js';
import { addFaceContact, faceWindowTimes } from './face-reach.js';
import { FOOT_HEEL, FOOT_TOE, clampEuler, contactPoints, eulerToQuat, fk, fkFull, groundOffset, quatToEuler, restJoints, type JointPose } from './skeleton.js';
import { footAt, turnFrameYaw } from './lively/layer.js';
import { poseCalMode } from './posecal.js';
import { IDLE_CALM_SHIFT, bodySpecOf, idleCalmOn } from './lively/body.js';
import { DEFAULT_POSE, LIE_LEGS, PART_JOINTS, RETURN_PARTS, getPose, getPoseOrDefault, mirrorJoints, registerCustomPose, resolvePoses, type LibraryPose, type PoseCycle } from './poses.js';
import { alternateFrames, circleFrames, circleRaiseVia, overheadCircleArm } from './cycles.js';
import { STOMP_STAGING, STOMP_WALK, namesStomp, stompReps, stompSpec, stompWalkOf, stompWalkStepMs, tenseArms } from './stomp.js';
import { isExercise, legCycleAt, legCycleBase, legCycleKind, legCycleOf, legCycleSwings } from './legcycle.js';
import { EXERCISE_MAX_MS, EXERCISE_MAX_REPS, EXERCISE_REPS, exerciseMentioned, splitSquatRuns } from './exercise.js';
import { FLOOR_REACH, solveKneelStance, solveKneelUpper, carryPose, feetOf, feetPlanted, floorBeatsOf, holdFrames, plantedMove, solveLowPose, toWorld, type Feet, type FloorBeat, type LowPose, type Stance } from './floorreach.js';
import { SNEAK, SNEAK_STAGING, flatFeet, sneakBeatsOf, sneakGait, sneakPose } from './sneak.js';
import { carryBeatsOf, carryGait, carryHoldPose, carryRootDecision, loadedSides, type ClipHeld } from './carry.js';
import { ROBOT_STAGING, robotRoutine, robotRunOf } from './robot.js';
import { chairRoutine, chairRunOf, type ChairRun } from './chair.js';
import { stairRoutine, stairRunOf, type StairRun } from './stairs.js';
import { fallRoutine, fallRunOf, lieBudgetOn, type FallRun } from './fall.js';
/** A lying run's 15 s budget (fall.ts fallRoutine maxMs) keeps this much in hand (the clip's own tail, the beats' retimes). */
const LIE_BUDGET_MARGIN_MS = 500;
import { KNEEL_LIFT, KNEEL_UP, SEAT_TUCK_LEGS, applyPosture, floorExitOn, foursVia, handsDownVia, heelSitHandZ, heelSitVia, kneelLiftVia, kneelUpVia, planCrawl, replantBetween } from './posture.js';
import { acroRoutine, acroRunOf, type AcroRun } from './acro.js';
import { handLookRoutine, handLookRunOf, type ClipGaze, type HandLookRun } from './handlook.js';
import { clapRoutine, clapRunOf, type ClapRun } from './clap.js';
import { boxRoutine, boxRunOf, type BoxRun } from './box.js';
import { chairRunOfInstrument, instrumentBlockedByCard, instrumentRoutine, instrumentRunOf, seatedPlay, type InstrumentRun } from './instrument.js';
import { toolBlockedByCard, toolRoutine, toolRunOf, type ToolRun } from './tool.js';
import { swimRoutine, swimRunOf, type SwimRun } from './swim.js';
import { hopRoutine, hopRunOf, type HopRun } from './hop.js';
import { groomRoutine, groomRunOf, type ClipGroom, type GroomRun } from './groom.js';
import { ballRoutine, ballRunOf, throwBall, throwsBall, type BallRun, type ClipBall } from './ball.js';
import { greetRoutine, greetRunOf, type ClipGreet, type GreetRun } from './greet.js';
import { gymRoutine, gymRunOf, type GymRun } from './gym.js';
import { tableRoutine, tableRunOf, type ClipTable, type TableRun } from './table.js';
import { choreRoutine, choreRunOf, type ChoreRun, type ClipChore } from './chores.js';
import { swingRoutine, swingRunOf, type SwingRun } from './swing.js';
import { doorRoutine, doorRunOf, type ClipDoor, type DoorRun } from './door.js';
import { marchRoutine, marchRunOf, type ClipMarch, type MarchRun } from './march.js';
import { prayRoutine, prayRunOf, type ClipPray, type PrayRun } from './pray.js';
import { phoneRoutine, phoneRunOf, type ClipPhone, type PhoneRun } from './phone.js';
import { handToolRoutine, handToolRunOf, type ClipHandTool, type HandToolRun } from './handtool.js';
import { prepClipEvents, type PrepEvents } from './prep.js';
import { strollClipEvents } from './stroll.js';
import { walkStyleClipEvents } from './walkstyle.js';
import { isOutdoorKind, outdoorClipEvents } from './outdoor.js';
import { craftClipEvents, craftSeatShift } from './craft.js';
import type { PrepSeatLike } from './props.js';
import type { CraftSeatLike } from './craftprops.js';
import { boardRoutine, boardRunOf, type BoardRun, type ClipBoard } from './board.js';
import { isRide, rideRoutine, rideRunOf, rideWorldPaths } from './ride.js';
import { isMount, mountRoutine, mountRunOf, mountWorldPaths } from './mount.js';
import { reactRoutine, reactRunOf, type ClipReact, type ReactRun } from './react.js';
import { jyRoutine, jyRunOf, type ClipJy, type JyRun } from './jugyoga.js';
import { fwRoutine, fwRunOf, type ClipFw, type FwRun } from './fencebowl.js';
import { flwRoutine, flwRunOf, isFlwRun, type ClipFlw, type FlwProp, type FlwRun } from './floorwall.js';
import { flowRoutine, flowRunOf, type ClipFlow, type FlowRun } from './flow.js';
import { mlbRoutine, mlbRunOf, type ClipMlb, type MlbRun } from './mlb.js';
import { fishBowRoutine, fishBowRunOf, type ClipFishBow, type FishBowRun } from './fishbow.js';
import { EFFORT_STAGING, effortBeatsOf, planEffort, type EffortState } from './effort.js';
import { THROW_HOLD_MAX_MS, THROW_LOW_RE, THROW_SET_HOLD_MAX_MS, THROW_SET_MOVE_MAX_MS, THROW_STAGING, planThrow, throwBeatsOf, throwWindupPose } from './throw.js';
import { OVERLAP_LAG, keyEasing, layerClearOn, overlapDelays, sampleClip, sampleKeysRaw, type LaggedClip } from './sample.js';
import { IDLE_STRENGTH, idleSeed } from './idle.js';
import { resolveStyle, type StyleParams } from './personality/profile.js';
import { footLockOn, supportOn } from './footlock.js';
import { RUN_GAIT, RUN_STEP_MS, RUN_STRIDE_M, GAIT_KIND_STRIDE, GAIT_KIND_TIME, GAIT_STEP_MS, GAIT_STRIDE_M, LEGACY_STEP_M, TURN_PIVOT, gaitKindOf, planGait, type WalkArms } from './gait.js';
import { STYLE100_DEFAULT, resolveStyle100, styledIdleStrength, type Style100Options, type Style100Params } from './style100/style.js';
import { planAnchor } from './anchor/types.js';
import { SPIN_STAGING, liftedFoot, namesSpin, planSpin, spinBeatsOf } from './spin.js';
import { addArcs, characterTraits, PERSONALITY_LAYERS as L, dominantOf, holdWindows, scheduleEvents, stylePose, SWING_ARM_POSES, walkSwing, type BeatTiming } from './personality/apply.js';
import { HOLD_JITTER, LIVELY_IDLE_SHIFT, MOVE_JITTER, PRE_ROLL_MS, RUN_TEMPO_JITTER, SCAN_PROMPT_RE, SCAN_RE, STILL_RE, evalGate, livelyRng, ownLook, scheduleLively, hipLeadOn, hipLeadV, pelvisRollOn, PELVIS_ROLL_UP, partTimeOn, PART_SIGMA, PART_SHIFT, holdBobOn, holdBob, staggerOn, stanceStagger, type LivelyBeatInfo, type LivelySpec } from './lively/spec.js';
import { capEmotion, clipWavePoses, varyPose } from './lively/pose.js';
import { WAVE_PERIOD_MS, swingAt, waveAt, waveCycles } from './lively/wave.js';
import { adaptSegment, awayFromRest, fadeMs, ownedJoints, ownedParts, plantFeet, settleLegs, slerpEuler, slerpPose, smooth01, SEG_MAX_EXTRA_HOLD_MS, type AdaptedSegment, type SegFrame } from './motionlib/adapt.js';
import type { RealWindow } from './sample.js';
import { compileTimelineDetailed } from './timeline/compile.js';
import { FIX_TOL, finalizeKeys, handPeakPerUnit, type AnatomyRecord } from './anatomy/apply.js';
import { anatomicalBlend, blendPath, jointViolations, maxViolation, projectFeasible } from './anatomy/feasible.js';
import { composeJoint, decomposeJoint, dirFrom } from './anatomy/swing.js';
import { danceGridOn, planDance, type DancePlan, type DancePhasePlan } from './dance/plan.js';
import { danceRun, type DancePhaseInput } from './dance/run.js';
import { parseFootwork } from './anatomy/footwork.js';
import { secondarySpecOf } from './secondary/spec.js';
import { resolveCoupling, type CouplingRequest } from './coupling/params.js';
import { couplingSpecOf, mocapOverlapDelays } from './coupling/spec.js';
import type { SecondaryDecision } from './secondary/params.js';
import { EFFORT_STRIKE, beatEfforts, type BeatEffort } from './beat-effort.js';
import { HAND_KEEP, PATH_RE, handGoalOf, handTargetOn, placeHandAtGoal } from './hand-target.js';
import { FIT_KEEP, fitPose, forearmFitOn, poseFitOn, strokeDirOn, strokeEndOn, strokeFrontOn, twistFitOn } from './pose-fit.js';
import { STROKE_DOWN_RE, STROKE_STRAIGHT_RE, scriptTargets, type BeatTargets } from './judge/fidelity.js';
import { STANCE_LEGS, groundStance, groundStanceOn, liftsFoot, stanceStepOf, stanceStepOn, type StanceStep } from './stance.js';
import { handPathOn } from './hand-path.js';
import { CHAIN_KEY_MS, CHAIN_LEAD, LOAD, PACE, RECOVER, STRIKE, drivePoseFit, effortPaceOn, effortTimeOn, handChord, loadMs, recoverMs, strikeDriveOn, strikeMs, strikePathOn, strikeStanceOn, strikeTurn } from './strike.js';

/** Path words of a repeated or circling move (hand-target.ts PATH_RE without the one-stroke verbs swing / sweep / snap /
 *  flick / pump): a stroke-down line with one of them is still not fitted. */
const REPEAT_PATH_RE = /\b(?:wav\w*|circl\w*|shak\w*|wiggl\w*|flap\w*|stir\w*|rub\w*|scratch\w*|tap\w*|drum\w*|clap\w*|twirl\w*|roll\w*|bounc\w*|wobbl\w*|jiggl\w*|loop\w*|alternat\w*|repeat\w*|times\b)/;
/** The strike drive's share of its turn on a stroke the words send straight down (HUMANOID_STROKE_FRONT). */
const STRAIGHT_TURN = 0;

// ---------- Timing constants ----------
// Calibrated on the 77 real mocap clips (scripts/timing-study.ts, docs/quality/timing-study.md).
/**
 * Transition time into a beat's pose, Fitts-like: T = TEMPO_MS[tempo] + TEMPO_MS_PER_M[tempo] * D, where D is the
 * largest world-space joint travel (m). Real discrete moves (reach, raise, bow, gesture; 0.25-0.9 m) take 0.9-1.25 s
 * at a normal pace (median 1.1 s), 0.5-0.7 s when quick (happy/angry/childish takes) and 1.1-2.5 s when tired, sad
 * or old; duration grows only weakly with amplitude (average speed rises instead).
 */
export const TEMPO_MS: Record<string, number> = { snappy: 420, normal: 650, slow: 1050 };
export const TEMPO_MS_PER_M: Record<string, number> = { snappy: 250, normal: 400, slow: 650 };
/** Root steps take half a gait cycle (real walks: full cycle 1.1-1.3 s, sad 1.7 s, happy 1.0 s). */
export const STEP_MS: Record<string, number> = { snappy: 500, normal: 600, slow: 830 };
/**
 * Big moves are slowed so no joint travels faster than this on average (m/s): T = max(T, maxDisplacement / speed).
 * Real 0.6-1.0 m reaches average 0.5-1.45 m/s (median 0.9).
 */
export const MAX_AVG_SPEED = 1.5;
/** Hold time after a beat's pose lands, scaled by HOLD_TEMPO. Real holds between moves: p25 330, p50 630, p75 1130 ms. */
export const HOLD_MS: Record<string, number> = { none: 0, short: 450, long: 1000 };
export const HOLD_TEMPO: Record<string, number> = { snappy: 0.85, normal: 1, slow: 1.3 };
/**
 * Cyclic poses hold for at least this many whole periods (real waves: median 7 cycles, p25 3-4), with periods scaled
 * by CYCLE_TEMPO (real wave periods: 430-670 ms quick/normal, 930-1530 ms tired/exhausted/old).
 */
export const CYCLE_REPEATS: Record<string, number> = { none: 2, short: 4, long: 6 };
export const CYCLE_TEMPO: Record<string, number> = { snappy: 0.85, normal: 1, slow: 1.6 };
/** In clips with this many beats or more, a cyclic hold lasts at most SEQUENCE_CYCLE_MS (but >= CYCLE_REPEATS.none periods). */
export const SEQUENCE_BEATS = 3;
export const SEQUENCE_CYCLE_MS = 2400;
/** Cycle amplitude ramps in (and out) over this fraction of a period, so the oscillation starts and stops smoothly. */
export const CYCLE_RAMP = 0.5;
/** Neutral lead-in before the first beat moves (real clips: lead-in p75 270 ms). */
export const LEAD_IN_MS = 300;
/** anticipate_overshoot: anticipation takes this fraction of the transition... */
export const ANTICIPATION_FRAC = 0.25;
/** ...moving this fraction of the move in the opposite direction. */
export const ANTICIPATION_AMOUNT = 0.15;
/** Overshoot past the target by this fraction, then settle over SETTLE_FRAC * transition (min 120 ms). */
export const OVERSHOOT_AMOUNT = 0.12;
export const SETTLE_FRAC = 0.4;
/** Final settle (lead-out) after the last beat: the clip ends on the last pose, never snaps to rest. */
export const FINAL_SETTLE_MS = 400;
/**
 * Jumps and hops keep the old, ballistic timing (rise/fall time is set by gravity, not by style): T = max(tempo,
 * maxDisplacement / AIR_MAX_AVG_SPEED).
 */
export const AIR_TEMPO_MS: Record<string, number> = { snappy: 300, normal: 550, slow: 900 };
export const AIR_MAX_AVG_SPEED = 3;
/** Airtime hold cap for jump_tuck (you can't hang in the air). */
export const AIR_HOLD_MS = 100;
/** Level changes (stand <-> sit/kneel) pass through a squat/crouch and take this much longer. */
export const VIA_STRETCH = 1.5;

// ---------- Script timing (planner 'script': BeatDecision.timing) ----------
/**
 * The director's script gives seconds per beat; System 0 honours them only inside the real-motion ranges for the
 * chosen tempo (docs/quality/timing-study.md: discrete moves 0.5-0.7 s quick, 0.9-1.25 s normal, 1.1-2.5 s tired/slow),
 * and never faster than MAX_AVG_SPEED allows for the actual joint travel. Steps and jumps keep their gait/ballistic timing.
 */
export const SCRIPT_MOVE_MS: Record<string, [number, number]> = { snappy: [400, 900], normal: [600, 1600], slow: [900, 2500] };
/** Script holds: real holds p25-p75 330-1130 ms, a shrug holds 1.5 s, people stay seated 0.8-3.8 s. */
export const SCRIPT_HOLD_MS: [number, number] = [0, 3000];
/** Explicit repeat counts (BeatDecision.cycles) are capped here and by SCRIPT_CYCLE_MAX_MS of oscillation per beat. */
export const MAX_CYCLES = 8;
export const SCRIPT_CYCLE_MAX_MS = 6000;

const clampN = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
/** Script move time (ms) clamped to the tempo's real range. */
export function scriptMoveMs(tempo: string, ms: number): number {
  const [lo, hi] = SCRIPT_MOVE_MS[tempo] ?? SCRIPT_MOVE_MS.normal;
  return Math.round(clampN(Number.isFinite(ms) ? ms : lo, lo, hi));
}
/** Script hold time (ms) clamped to SCRIPT_HOLD_MS. */
export function scriptHoldMs(ms: number): number {
  return Math.round(clampN(Number.isFinite(ms) ? ms : 0, ...SCRIPT_HOLD_MS));
}

// ---------- Root move constants ----------
export const STEP_M = 0.35;
export const TURN_DEG = 90;
/** Joints a spin plays raw (above the pelvis: the legs and the root keep the lively stance's foot placement). */
const DEG_C = Math.PI / 180;
const SPIN_RAW_JOINTS: JointName[] = ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'];
interface SpinRec { pivot: 'l' | 'r'; k0: number; k1: number; turn0: number; turn1: number; end: number }
/**
 * The lively stance places each planted foot at an offset in the body frame (a staggered / turned-out stance), which
 * turns with the body: on a pivot foot that offset would circle the toe round the floor. Each turning key's root
 * moves by the opposite of the offset's change since the turn began, so the visible pivot toe stays put (an offset
 * left at the end, after a half turn, fades out over the landing).
 */
function holdSpinPivot(keys: CompiledPoseKey[], r: SpinRec, st: LivelySpec['stance']): void {
  const side = r.pivot;
  const sgn = side === 'l' ? 1 : -1;
  const toeVis = (k: CompiledPoseKey): Vector3 => {
    const f = fkFull(k.joints, k.root);
    const pl = footAt(st, side, k.tMs);
    const gs = st.handoff && st.handoff.win.some(([a, b]) => k.tMs >= a && k.tMs <= b) ? evalGate(st.handoff[side], k.tMs) : evalGate(st.gate, k.tMs);
    const yaw = k.root.yaw * DEG_C;
    const left = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw)).multiplyScalar(sgn);
    const fwd = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const pos = f.pos[`${side}_ankle`].clone().addScaledVector(left, gs * pl.dx).addScaledVector(fwd, gs * pl.dz);
    const rot = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), sgn * gs * pl.yaw * DEG_C).multiply(f.rot[`${side}_ankle`]);
    return pos.add(new Vector3(...FOOT_TOE).applyQuaternion(rot));
  };
  const i0 = keys.findIndex((k, i) => i >= r.k0 && k.tMs >= r.turn0);
  if (i0 < 0) return;
  const ref = toeVis(keys[i0]);
  let dEnd: [number, number] | undefined;
  for (let i = i0 + 1; i <= r.k1; i++) {
    const k = keys[i];
    let d: [number, number];
    if (k.tMs <= r.turn1 || !dEnd) {
      const v = toeVis(k);
      d = [ref.x - v.x, ref.z - v.z];
      if (k.tMs >= r.turn1) dEnd = d;
    } else {
      // after the turn: the offset left over (a half turn) fades out over the landing
      const u = Math.min(1, (k.tMs - r.turn1) / Math.max(1, r.end - r.turn1));
      const e = 1 - u * u * (3 - 2 * u);
      d = [dEnd[0] * e, dEnd[1] * e];
    }
    k.root = { ...k.root, x: r3(k.root.x + d[0]), z: r3(k.root.z + d[1]) };
  }
}
/**
 * Stepping turns (docs/turnkneel.md): the gait pivots a stance foot on its toe while the other foot is in the air, but
 * the lively stance's turn-out swivels that foot about its ankle, so the visible toe circled a few cm. During each
 * pivot the root moves by the opposite of the visible toe's drift (only the pivot foot is on the floor then), and keeps
 * that shift for the rest of the clip (a few cm, never while both feet are down).
 */
interface TurnRec { k0: number; pivots: { foot: 'l' | 'r'; t0: number; t1: number }[] }
function holdTurnPivots(keys: CompiledPoseKey[], r: TurnRec, st: LivelySpec['stance']): void {
  const toeVis = (k: CompiledPoseKey, side: 'l' | 'r'): Vector3 => {
    const f = fkFull(k.joints, k.root);
    const pl = footAt(st, side, k.tMs);
    const wi = st.handoff ? st.handoff.win.findIndex(([a, b]) => k.tMs >= a && k.tMs <= b) : -1;
    const gs = wi >= 0 ? evalGate(st.handoff![side], k.tMs) : evalGate(st.gate, k.tMs);
    const tr = wi >= 0 ? st.handoff!.turn?.find((x) => x.i === wi) : undefined;
    const sgn = side === 'l' ? 1 : -1;
    const yaw = (tr ? turnFrameYaw(tr, side, k.tMs) : k.root.yaw) * DEG_C;
    const left = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw)).multiplyScalar(sgn);
    const fwd = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const pos = f.pos[`${side}_ankle`].clone().addScaledVector(left, gs * pl.dx).addScaledVector(fwd, gs * pl.dz);
    const rot = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), sgn * gs * pl.yaw * DEG_C).multiply(f.rot[`${side}_ankle`]);
    return pos.add(new Vector3(...FOOT_TOE).applyQuaternion(rot));
  };
  for (const p of r.pivots) {
    const i0 = keys.findIndex((k, i) => i >= r.k0 && k.tMs >= p.t0);
    if (i0 < 0) continue;
    const ref = toeVis(keys[i0], p.foot);
    let d: [number, number] = [0, 0];
    let i = i0 + 1;
    for (; i < keys.length && keys[i].tMs <= p.t1; i++) {
      const v = toeVis(keys[i], p.foot);
      d = [ref.x - v.x, ref.z - v.z];
      keys[i].root = { ...keys[i].root, x: r3(keys[i].root.x + d[0]), z: r3(keys[i].root.z + d[1]) };
    }
    for (; i < keys.length; i++) keys[i].root = { ...keys[i].root, x: r3(keys[i].root.x + d[0]), z: r3(keys[i].root.z + d[1]) };
  }
}
/** A stepping turn's words that ask for a look (the head pose picked for it is kept). */
const TURN_LOOK_RE = /\blook|\bglanc|\bpeer|\bgaz|\bover (?:the|his|her|their|your|one) shoulder/;
/** Hold after a spin lands (ms): the beat's hold is a breath, the spin was the action. */
const SPIN_HOLD_MAX_MS = 500;
export const HOP_M = 0.25;

/**
 * Key easing per beat easing. Every pose transition starts and ends at rest (bell-shaped speed; real moves peak near
 * the middle, peak/mean speed ~1.9): 'linear' is a near-constant cruise with short ease-in/out (peak/mean 1.43),
 * 'ease_out' accelerates briefly and decelerates long (peak at 32% of the move).
 */
export const BEAT_EASING_TO_KEY: Record<BeatEasing, string> = {
  linear: 'cubic-bezier(0.3, 0, 0.7, 1)',
  ease_in_out: 'ease_in_out',
  ease_out: 'cubic-bezier(0.3, 0, 0.4, 1)',
  anticipate_overshoot: 'ease_in_out',
};
/** Multi-key paths (gait mid-step, level-change via poses) move through their middle keys without stopping. */
const PATH_EASING = {
  first2: 'ease_in', last2: 'ease_out',
  /** 3+ segments: ease in to unit speed, cruise, ease out from unit speed. */
  first: 'cubic-bezier(0.5, 0, 0.75, 0.75)', mid: 'linear', last: 'cubic-bezier(0.25, 0.25, 0.5, 1)',
};
export const OVERSHOOT_EASING = 'cubic-bezier(0.35, 0, 0.3, 1)';
const RISE_EASING = 'cubic-bezier(0.25, 0.5, 0.45, 1)';
const FALL_EASING = 'cubic-bezier(0.6, 0, 0.8, 0.4)';

/** Key with engine-only extras (still a valid PoseKey). */
export interface CompiledPoseKey extends PoseKey {
  /** Meters above the grounded height (airborne keys); 0/undefined = feet on the floor. */
  lift?: number;
  /** Finer role: gait (mid-step), apex (top of a hop/jump), land, settle (final), cycle (hold oscillation). */
  role?: 'gait' | 'apex' | 'land' | 'settle' | 'cycle' | 'recover' | 'clear' | 'return' | 'real' | 'dance' | 'blend' | 'air';
}

/** One dance run's beat grid (docs/dance.md): count c is at t0Ms + c * countMs; phases start at phaseCounts[k]. */
export interface DanceGrid {
  bpm: number; countMs: number; t0Ms: number; entryCounts: number; counts: number; endCounts: number; phaseStarts: number[];
  /** Every beat the run covers (a merged cycle phase lists both of its beats; repeated passes list theirs again). */
  beats: number[];
  /** Per phase (aligned with phaseStarts): the beat it is labelled with, and the card key pose it stages. */
  phaseBeats?: number[]; phaseKeys?: string[];
  footwork: string; source: 'card' | 'decision'; closer?: number;
}
/** A seat prop (chair.ts): world position of the seat's centre, its top height, shown from t0 to t1 (ms; -1 = the clip's end). */
export interface ClipSeat { kind: string; x: number; z: number; yaw: number; h: number; t0: number; t1: number; /** stairs / ladder: risers / rungs, the handrail's side */ n?: number; rail?: number; /** a wall / a paint strip (tool.ts): width, bottom */ w?: number; lo?: number; /** a pool (swim.ts): its length (w its width, h the waterline) */ len?: number; /** a door (door.ts): the hinge side, the handle, the leaf's turn / the handle's press over time ([tMs, deg]) */ door?: { hinge: 1 | -1; handle: 'lever' | 'knob'; path: [number, number][]; press: [number, number][] }; /** a chore's furniture (chores.ts): the free side, the plates' pick / rack, the tap's runs, the shirt's slide, the pots (world) */ chore?: { m: 1 | -1; plates?: [number, number][]; pre?: number; tap?: [number, number][]; shift?: [number, number][]; pots?: [number, number][] }; /** a workbench's nail (handtool.ts): its spot (seat frame), its exposed length over time ([tMs, m]) */ nail?: { x: number; z: number; path: [number, number][] }; /** a kitchen counter's / the saw bench's work (prep.ts, props.ts PrepSeatLike: seat frame, absolute ms) */ prep?: PrepSeatLike; /** a ride's boards (board.ts): the kind, their paths ([tMs, x, z, yaw, y, pitch, roll], world), the scenery's area, the wave's side */ board?: { kind: 'skate' | 'ski' | 'surf' | 'snow' | 'bike' | 'kayak' | 'canoe' | 'iceskate' | 'car' | 'horse' | 'lasso'; paths: number[][][]; area: number[]; wave?: number }; /** a bowling lane (fencebowl.ts): the ball at the pins (ms), its line across the lane */ bowl?: { strike: number; bx: number }; /** a crawl's beams / bar, a climbing wall's holds, a breaking mat (floorwall.ts): the geometry in the prop's frame */ flw?: Omit<FlwProp, 'kind' | 'x' | 'z' | 'yaw'>; /** a cooker / an easel / a pool table (craft.ts, props.ts CraftSeatLike: seat frame, absolute ms) */ craft?: CraftSeatLike }
export interface CompiledClip extends LaggedClip { keys: CompiledPoseKey[]; anatomy?: AnatomyRecord; dance?: DanceGrid[]; seats?: ClipSeat[]; falls?: ClipFall[]; acro?: ClipAcro[]; held?: ClipHeld[]; gaze?: ClipGaze[]; swim?: ClipSwim[]; hop?: ClipHop[]; groom?: ClipGroom[]; ball?: ClipBall[]; greet?: ClipGreet[]; gym?: ClipGym[]; table?: ClipTable[]; chore?: ClipChore[]; swing?: ClipSwingStroke[]; door?: ClipDoor[]; march?: ClipMarch[]; pray?: ClipPray[]; phone?: ClipPhone[]; handtool?: ClipHandTool[]; fishbow?: ClipFishBow[]; board?: ClipBoard[]; react?: ClipReact[]; jugyoga?: ClipJy[]; fencebowl?: ClipFw[]; floorwall?: ClipFlw[]; flow?: ClipFlow[]; mlb?: ClipMlb[]; run?: ClipRun[] }
/** A running beat (gait.ts RunGait): its window [t0, t1] (ms; a moving support, dyn) and its flights (air: both feet off the floor). */
export interface ClipRun { t0: number; t1: number; air: [number, number][]; dyn: boolean }
/**
 * A staged swing / throw (swing.ts, docs/swing.md): its window [t0, t1] (ms), the feet's steps / a split step (air: no
 * grounding / sliding check), dyn (the balance check is skipped: the swing moves the body over its feet), the fast
 * windows (the downswing to the finish: the smoothness check's speed limits are raised there), the strokes' contact /
 * release times, the implement and the second hand's grip windows [t0, t1, gap].
 */
export interface ClipSwingStroke { kind: string; side: 'l' | 'r'; t0: number; t1: number; air: [number, number][]; dyn: boolean; fast: [number, number][]; strokes: { kind: string; t: number; t0: number; t1: number }[]; implement?: { object: string; side: 'l' | 'r'; grips: [number, number, number][] }; /** The fast windows' own limits (m/s, deg/s: sport.ts run-ups, a bowling arm, a spike's whip; else the judge's swing limits). */ limits?: { speed: number; bone: number } }
/** A staged swim (swim.ts): in the water [t0, t1] (ms; no grounding / sliding / balance check, the body kept at the surface) at the waterline `water` (m). */
export interface ClipSwim { kind: string; t0: number; t1: number; water: number }
/** A staged hop / skip / hopscotch / one-leg balance (hop.ts): its window [t0, t1] (ms) and its flights (no grounding / sliding check inside them; a stance foot on its toe stands); dyn = the balance check is skipped in the window (hopping, skipping: a moving support). */
/** A staged floor exercise / lift (gym.ts): its window [t0, t1] (ms), the time on the floor / a bench (no grounding, sliding or balance check), both feet off the floor (a burpee's jump), the reps (start, turning point, end; the curling arm), the count the prompt named, the deadlift's bar line. */
export interface ClipGym { kind: string; t0: number; t1: number; floor: [number, number][]; air: [number, number][]; reps: { t0: number; mid: number; t1: number; side?: 'l' | 'r' }[]; count?: number; bar?: { x: number; z: number }; load?: { t0: number; t1: number; ratio: number }; dyn?: [number, number][] }
export interface ClipHop { kind: string; t0: number; t1: number; air: [number, number][]; dyn: boolean }
/** A staged fall (fall.ts): the deliberate balance loss [t0, t1] (ms) and the time on the floor. */
export interface ClipFall { t0: number; t1: number; floor: [number, number][]; end: number }
/** A staged acrobatic move (acro.ts): the move's window [t0, t1] (feet off / on the hands: no grounding / sliding check) and its dynamic parts (no balance check, fast joints allowed). */
export interface ClipAcro { kind: string; t0: number; t1: number; dyn: [number, number][] }
/** Chair run (chair.ts): the move time recorded for it, and the real window's fade in. */
const CHAIR_TRANSITION_MS = 1350;
const CHAIR_FADE_MS = 200;
/** Arm picks a seated beat does not play over the seat (a lowering body's balance reach / swing). */
const CHAIR_NOT_GESTURE = new Set(['reach_forward', 'swing_forward', 'swing_back', 'arm_out_side']);

interface BaseRoot { x: number; z: number; yaw: number }
/** Down on a floor reach (floorreach.ts): the planted feet and the standing base the reach started from (character
 * frame = that base), the current pelvis root in that frame, the reach. */
interface FloorState { feet: Feet; base0: BaseRoot; root: { x: number; y: number; z: number }; fb: FloorBeat; stance?: Stance }
/** A staged kneel (docs/turnkneel.md): the standing feet and base it stepped down from, its root and stance there. */
interface KneelState { feet: Feet; base0: BaseRoot; root: { x: number; y: number; z: number }; stance: Stance }
interface State { joints: JointPose; base: BaseRoot; lift: number; /** A root height of its own (a staged fall's body on the floor: not the feet / knees / seat grounding). */ y?: number; legs?: string; carryLegs?: Partial<JointPose>; floor?: FloorState; kneel?: KneelState; effort?: EffortState; effortEnd?: boolean; sneakHeel?: number }

/**
 * Kneels (docs/turnkneel.md): a stand -> kneel_left / kneel_right beat is staged on planted feet as a half-kneel (the
 * kneeling foot steps back, lifted, onto its tucked toes, the weight over the front foot until the knee is down), and
 * the rise to standing steps it forward again. Off (HUMANOID_KNEEL=0): the pose path, which slid the back foot ~70 cm.
 */
export const KNEEL_STEP = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_KNEEL !== '0' };
/**
 * A kneel from a crouch (and the rise from a kneel into a crouch or squat) is the staged half-kneel too, from where the
 * feet stand (docs/gen-bench.md "Low transitions"; env HUMANOID_LOW_KNEEL=0: the pose path, which slid the stepping
 * foot 48-75 cm and went up 6 cm on the way). Not from a squat: its feet are up on the balls, which the planted move's
 * leg solve cannot hold (a knee pop).
 */
export const lowKneelOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_LOW_KNEEL !== '0';
const LOW_KNEEL_FROM = new Set(['crouch', 'squat']);
/** A staged kneel's descent / rise takes at least this long (ms). */
const KNEEL_STEP_MS = 1250;
/** Share of the way the pelvis moves sideways over the front foot while the other foot steps. */
const KNEEL_WEIGHT = 0.9;

/**
 * Root-motion switches (A/B measurement only). gait: stage step/turn beats as real stepping (gait.ts); false = the
 * pre-gait engine (root lerp + one mid-step key). Env HUMANOID_GAIT=0 turns it off in Node scripts.
 */
export const ROOT_MOTION = { gait: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_GAIT !== '0' };

/**
 * In-place leg cycles (legcycle.ts, docs/legcycle.md): a beat on the spot whose words name marching, running /
 * jogging, stomping or foot tapping plays that cycle in its hold (both feet down at the start and end, driven arms in
 * opposition) instead of the 'march' pose's knee-up still plus oscillation. Env HUMANOID_LEGCYCLE=0 turns it off in
 * Node scripts (A/B).
 */
export const LEG_CYCLES = { on: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_LEGCYCLE !== '0' };
/** Hold keys per leg-cycle period, and the leg cycle's amplitude ramp in / out (fraction of a period). */
const LEG_KEYS_PER_PERIOD = 16;
const LEG_RAMP = 0.3;
/** Shortest leg-cycle hold (ms) when the script gives no repeat count. */
const LEG_CYCLE_MIN_MS = 2000;
const paceEnv = (k: string): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[k] !== '0';
/**
 * Pacing (docs/gen-bench.md "Small moves"): clips ran 2-3x their script's length on holds that add no meaning.
 * HUMANOID_PACE_LEGRUN=0: LEG_CYCLE_MIN_MS per beat (three tapping beats tapped 6 s for a 1.7 s script); now the
 * minimum is for the run of consecutive beats playing the same leg cycle, a beat that continues it plays its own hold.
 * HUMANOID_PACE_SLOWCYC=1 (opt-in): a timed hold plays at least CYCLE_REPEATS.none whole periods of its slowest cycle
 * (a 1.4 s sway for a 0.5 s script hold: 2.8 s); with it a slow cycle (period >= SLOW_CYCLE_MS) plays at least one, its
 * ramp shortened so the one sway still reaches full size. Shorter, but blind pairwise preferred the two sways (natural
 * 3 / 5 / 2 tie over 10 changed clips), so it is off. HUMANOID_PACE_LOWWALK=0: a crouched walk that is not a sneak
 * stepped at the sneak's 1 s per step (monkey: 4 steps 5.7 s for a 1.2 s script); now at most LOW_WALK_STEP_MS.
 */
export const paceLegRunOn = (): boolean => paceEnv('HUMANOID_PACE_LEGRUN');
export const paceSlowCycOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_PACE_SLOWCYC === '1';
export const paceLowWalkOn = (): boolean => paceEnv('HUMANOID_PACE_LOWWALK');
const SLOW_CYCLE_MS = 1000;
/** Shortest run of a bounce on the spot (legcycle.ts HUMANOID_BOUNCE_CYCLE): about three bounces. */
const BOUNCE_MIN_MS = 1300;
const SLOW_ONE_RAMP = 0.25;
const LOW_WALK_STEP_MS = 750;

/**
 * Lively stance foot hand-off (docs/walk.md): inside a walk, the stance layer's foot placement (toe-out, forward /
 * sideways offset) is faded out during each foot's first swing and back in during its last, instead of with the
 * stance gate while the feet are planted (that slid the planted feet ~5-8 cm at every walk start and stop). Env
 * HUMANOID_FOOT_HANDOFF=0 turns it off in Node scripts (A/B).
 */
export const LIVELY_FOOT_HANDOFF = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_FOOT_HANDOFF !== '0';

/**
 * Phrase overlap (docs/transitions.md): when a beat ends with its return to rest and another beat follows, the next
 * beat's move starts this share of the return's duration before the return lands; the two motions are composed
 * (each joint keeps its own curve) instead of the body stopping dead at neutral between the moves. 0 = sequential
 * (the engine before). Env HUMANOID_PHRASE_OVERLAP sets it in Node scripts (A/B).
 */
export const PHRASE = { overlap: Number((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_PHRASE_OVERLAP ?? 0.75) || 0 };
/** Key spacing (ms) of the composed overlap window (a dense chain: the sampler interpolates it C1). */
export const PHRASE_KEY_MS = 40;
/** Shortest overlap worth composing (ms). */
const PHRASE_MIN_MS = 60;

/**
 * Beat overlap (docs/gen-bench.md "Flow"): a pose -> hold -> next move join of a generic clip starts the next move
 * `into` of the arrival's time (at most intoMaxMs) before the arrival lands, in place of the hold; the two moves are
 * composed per joint (bakeBeatJoin) and the next move takes the hold's time (at most `slow` x its own). The trunk
 * starts it leadMs early (spine, chest, neck, head by BEAT_LEAD_SHARE; not the pelvis: its lead over the legs moved the
 * weight off the feet). The legs and the pelvis crossfade (legsFade), and an arm the composition carries into the body
 * or out of its range crossfades too. Left alone: held poses (HELD_RE in the beat's words, a script hold >= heldMs), a
 * walk, step or hop next (travel: 0; composed, the steps put the weight outside the feet), a bent or narrow stance
 * either side (BEAT_OVERLAP_BENT), and both moves carrying the legs. A snappy accent is overlapped only snapInto of its
 * arrival (at most snapIntoMaxMs), so it lands sharp. The end of a cycle (a wave) or of a walk overlaps endInto of its
 * last endMs. On by default; HUMANOID_BEAT_OVERLAP=0 (read at call time) or CompileOptions.beatOverlap: 0 restores the
 * beats in sequence.
 */
export const BEAT_OVERLAP = { into: 0.4, intoMaxMs: 320, snapInto: 0.15, snapIntoMaxMs: 120, slow: 1.5, leadMs: 90, heldMs: 900, minHoldMs: 120, minMoveMs: 120, endMs: 300, endInto: 0.8, legsDeg: 12, armClearM: -0.02, legsFade: 1, travel: 0 };
/** Beat keys C1 (sample.ts plateauSeg; docs/gen-bench.md "Flow"): HUMANOID_PLATEAU=0 (read at call time) restores the eased keys. */
export const plateauOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_PLATEAU === '1';
export const beatOverlapOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_BEAT_OVERLAP !== '0';
const BEAT_LEAD_SHARE: Partial<Record<JointName, number>> = { spine: 1, chest: 0.8, neck: 0.55, head: 0.3 };
/** Leg poses a beat overlap leaves alone (either side of the join). */
const BEAT_OVERLAP_BENT = /crouch|squat|kneel|sit|lunge|tiptoe|all_fours|bounce|jump|kick|march|one_leg|lift|hop|floor|lie|prone/;
/** A beat whose words make its pose a hold. */
const HELD_RE = /\b(?:hold|holds|holding|held|freez\w*|frozen|paus\w*|motionless|still(?:ness)?|wait|waits|waiting|stays?|remains?|strikes? a pose|poses? for)\b/i;

/** Legs picks GROUND_STANCE leaves alone (their own staging lifts or lowers a foot). */
const GROUND_SKIP_LEGS = new Set(['kick_right', 'march', 'tiptoe', 'foot_tap_left', 'foot_tap_right', 'bounce', 'jump_tuck', 'kneel_left', 'kneel_right', 'sit', 'squat', 'all_fours', 'lie_back', 'lie_front', 'lunge_left', 'lunge_right']);
/** Legs poses a gait can start from and walk with (the walk ends standing; stand_wide keeps its stance). */
const GAIT_LEGS = new Set(['stand', 'stand_wide', 'march', 'step_left_forward', 'step_right_forward', 'bounce', 'foot_tap_right', 'foot_tap_left']);

/** walkArmsDecision on (read at call time; HUMANOID_WALK_ARMS=0 restores the held swing poses). */
export const walkArmsOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_WALK_ARMS !== '0';
/** The library's walk-swing arm poses ("swung forward / back as when walking or running"). */
const WALK_SWING_ARMS = new Set(['swing_forward', 'swing_back']);
/** Picks a swing-with-the-steps direction lands on when the library has no running arm (a raised fist or a wave stays). */
const WALK_SWING_MISREADS = new Set(['point_forward', 'reach_forward', 'point_back', 'arm_out_side']);
/** walkArmsDecision's legs fix on (read at call time; HUMANOID_WALK_LEGS=0 restores the picked legs). */
/** false = no low walk (env HUMANOID_LOW_WALK=0, read at call time): a crouch / squat pick on a stepping beat slides as before. */
export const lowWalkOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_LOW_WALK !== '0';
/** false = no run gait (env HUMANOID_RUN=0, read at call time): a running beat walks as before. */
export const runGaitOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_RUN !== '0';
/** A forward walking beat whose words run (docs/gen-bench.md "Footfalls"): "runs away", "sprints off", "flees", "dashes". */
const RUN_RE = /\b(?:run|runs|running|ran|sprint\w*|dash(?:es|ed|ing)?|flee\w*|fled|bolt(?:s|ed|ing)?|races?|raced|racing|jog\w*|scurr\w*|scamper\w*)\b/i;
/**
 * "Hurries off", "hurried away", "rushes out" (docs/gen-bench.md "Played speed"): a hurry is a run, not the brisk walk
 * the script's legs words ("walk six quick steps") gave it. HUMANOID_RUN_WORDS=0 (read at call time) walks them as before.
 */
const HURRY_RE = /\bhurr(?:y|ies|ied|ying)\b|\brush(?:es|ed|ing)? (?:off|away|out|forward|ahead)\b/i;
export const runWordsOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_RUN_WORDS !== '0';
/** ... unless they run something else ("runs a hand through the hair") or run on the spot. */
const RUN_NOT_RE = /\brun\w* (?:a|the|his|her|their|your|my) (?:hand|finger|fingers|eye|eyes|comb|tongue)\b|\b(?:in place|on the spot)\b/i;
export const walkLegsOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_WALK_LEGS !== '0';
/** Legs picks that a walking direction was misread as (a crouch, a lunge; a tiptoe walk or a kneel keeps its own staging). */
const WALK_LEGS_SWAP = new Set(['crouch', 'lunge_left', 'lunge_right', 'jump_tuck']);
/** A walk that continues a low posture (the beat before crouched) keeps it. */
const LOW_LEGS = new Set(['crouch', 'squat', 'kneel_left', 'kneel_right', 'sit', 'all_fours']);
/** Extra-vocabulary legs down on both knees (poses.ts EXTRA_POSES): the foot lock leaves their beats alone. */
const KNEES_DOWN = new Set(['all_fours']);
const WALK_LEGS_RE = /\b(?:walk\w*|run\w*|jog\w*|step\w*|strides?|dash\w*|hurr\w*|flee\w*|sprint\w*)\b/i;
/** A walking direction that asks for a low / crouched / tiptoe walk keeps its legs (sneak and crouch-walk staging). */
const LOW_LEGS_RE = /\b(?:crouch\w*|low\w*|squat\w*|knees? (?:bent|deep)|bent knees|bend\w*|kneel\w*|tiptoe\w*|toes|creep\w*|crawl\w*|prowl\w*|stalk\w*)\b/i;
/** A script arm direction that only swings / pumps the arm with the steps ("pump the arms opposite the legs"). */
const WALK_ARM_RE = /^\s*(?:swing\w*|pump\w*)(?: (?:the|it|that) (?:(?:left|right|free) )?(?:arm|hand|fist))? (?:forward|back)\b|\b(?:swing\w*|swung|pump\w*)\b.*\b(?:walk\w*|run\w*|step\w*|stride\w*|legs?|opposite|jog\w*|gait|pace)\b|\b(?:swing\w*|pump\w*) (?:loosely|naturally|freely|briskly|hard|fast|quickly)\b/i;
/**
 * A walking beat (a step_* root on gait legs) whose arm only swings with the steps (a walk-swing pick, or a pick for
 * a script direction that says so: "pump the arm forward and back with the run" was staged as point_forward): the
 * arm rests, so the gait swings it against the legs (gait.ts counter-swing). Held, the pose kept the arms out front,
 * still, through every step ("run away" read as a zombie walk; docs/gen-bench.md "Motion coverage"). Returns the
 * decision itself when nothing changes. Pure.
 */
export function walkArmsDecision(d: SequenceDecision): SequenceDecision {
  const arms = walkArmsOn(), legs = walkLegsOn();
  if (!arms && !legs) return d;
  let changed = false;
  const beats = d.beats.map((b0) => {
    let b = b0;
    const body = d.plan?.script?.beats[b.beatIndex]?.body;
    // a walk of 2+ steps whose legs pick is not a walking leg (no gait: one legacy 0.35 m slide) while the script's legs
    // direction walks / runs upright from an upright beat ("run about six quick steps" picked crouch): walking legs
    if (legs && b.root.startsWith('step_') && (b.steps ?? 1) >= 2 && !GAIT_LEGS.has(b.poses.legs) && WALK_LEGS_SWAP.has(b.poses.legs) &&
      WALK_LEGS_RE.test(body?.legs ?? '') && !LOW_LEGS_RE.test(body?.legs ?? '') && !LOW_LEGS.has(d.beats.find((x) => x.beatIndex === b.beatIndex - 1)?.poses.legs ?? '')) {
      b = { ...b, poses: { ...b.poses, legs: b.root === 'step_right' || b.poses.legs === 'lunge_right' ? 'step_right_forward' : 'step_left_forward' } };
      changed = true;
    }
    if (!arms || !b.root.startsWith('step_') || !GAIT_LEGS.has(b.poses.legs)) return b;
    const swings = (part: 'left_arm' | 'right_arm') => b.poses[part] !== 'rest' && (WALK_SWING_ARMS.has(b.poses[part]) || ((b.steps ?? 1) >= 2 && WALK_SWING_MISREADS.has(b.poses[part]) && WALK_ARM_RE.test(body?.[part] ?? '')));
    const l = swings('left_arm'), r = swings('right_arm');
    if (!l && !r) return b;
    changed = true;
    return { ...b, poses: { ...b.poses, ...(l ? { left_arm: 'rest' } : {}), ...(r ? { right_arm: 'rest' } : {}) } };
  });
  return changed ? { ...d, beats } : d;
}
/** A moving arm gesture (a library pose with its own cycle) and the words that ask for it (docs/gen-bench.md "Free arm"). */
const GESTURE_WORDS: Readonly<Record<string, RegExp>> = {
  beckon: /\bbeckon\w*|\bcome here\b|\bcurl\w*|\bsummon\w*|\bcall\w* (?:\w+ ){0,2}over\b|\bwav\w* (?:\w+ ){0,2}(?:over|closer|in)\b/,
  wave: /\bwav\w*|\bside to side\b|\bwag\w*|\bhello\b|\bgoodbye\b|\bbye\b|\bgreet\w*/,
  scratch_head: /\bscratch\w*|\brub\w*/,
};
/** A line that asks for a repeated motion of its own (a sway, swing, flap, shake ...): a cycled gesture may play it. */
const CYCLE_WORDS_RE = /\b(?:sway\w*|swing\w*|flap\w*|shak\w*|wiggl\w*|circl\w*|rock\w*|pump\w*|bob\w*|flutter\w*|twirl\w*|oscillat\w*|back and forth|to and fro|up and down|repeatedly|twice|again)\b/;
/** Free-arm pick guard (docs/gen-bench.md "Free arm"; HUMANOID_PICK_GUARD=0: off, read at call time). */
export const pickGuardOn = (): boolean => process.env.HUMANOID_PICK_GUARD !== '0';
/**
 * A moving gesture (beckon, wave, scratch_head: a cycled library arm) picked for an arm whose script line asks for none
 * of it ("set the elbow bent beside the ribs, forearm forward, hand tucked near the waist" played a beckon: the forearm
 * and wrist curling 18 / 25 deg at 1.5 Hz) goes back to the decision model's own pick for that part when that pick was
 * something else (self-correct repicked 15 of the 19 beckons on the bench from elbow_bent). A held line keeps the pick.
 * Returns the decision itself when nothing changes. Pure.
 */
export function wordedGestureDecision(d: SequenceDecision): SequenceDecision {
  if (!pickGuardOn()) return d;
  const raw = (d.raw as { primary?: { beats?: { beatIndex: number; poses: Record<string, string> }[] } } | undefined)?.primary?.beats;
  if (!raw?.length || !d.plan?.script?.beats) return d;
  let changed = false;
  const beats = d.beats.map((b) => {
    let poses = b.poses;
    for (const part of ['left_arm', 'right_arm'] as const) {
      const words = GESTURE_WORDS[poses[part]];
      const line = (d.plan.script?.beats[b.beatIndex]?.body?.[part] ?? '').toLowerCase();
      if (!words || !line || words.test(line) || /^\s*(?:hold|holds|keep|keeps|stay|stays|remain|remains|continue)\b/.test(line) || CYCLE_WORDS_RE.test(line)) continue;
      const own = raw.find((x) => x.beatIndex === b.beatIndex)?.poses?.[part];
      if (!own || own === poses[part] || GESTURE_WORDS[own] || own.startsWith('c_')) continue;
      poses = { ...poses, [part]: own };
      changed = true;
    }
    return poses === b.poses ? b : { ...b, poses };
  });
  return changed ? { ...d, beats } : d;
}
/** A sneak beat's words that step / stop (its root follows them). */
const SNEAK_STEP_RE = /\b(?:sneak(?:s|ing)?|creep(?:s|ing)?|tiptoe(?:s|ing)?|steps?|stepping|walks?|moves?|edges?|inch(?:es)?|advances?|pads?|slinks?)\b[^.;]{0,30}\b(?:forward|ahead|toward|towards|across|closer|past|along|up to|steps)\b/;
const SNEAK_STOP_RE = /\b(?:paus\w*|stops?|freez\w*|halts?|holds? still|stands? still|listens?|waits?|crouch\w* (?:low|down)|stays? (?:low|still))\b/;
/** Legs a sneak beat replaces with its crouched stance (a crouch / kneel / sit pick is kept). */
const SNEAK_LEGS = new Set(['stand', 'stand_wide', 'march', 'step_left_forward', 'step_right_forward', 'tiptoe', 'lunge_left', 'lunge_right']);
/** Standing legs picks whose pose lifts a foot (a cycle does not start from them). */
const LIFTED_LEGS = new Set(['kick_right', 'lunge_left', 'lunge_right', 'tiptoe']);
/** Floor reach (floorreach.ts): a kneel / sit pick the words name keeps the pose path; shortest descent / rise; the grasp hold's range. */
const FLOOR_KNEEL_LEGS = new Set(['kneel_left', 'kneel_right', 'sit']);
const FLOOR_KNEEL_RE = /\bkneel\w*|\bknelt\b|\bon (?:one|a|his|her|their|the \w+) knee|\bsit\w*|\bsat\b|\bseated\b/;
const FLOOR_MOVE_MIN_MS = 750;
/** A half-kneel's descent / rise (a step back and the knee down) takes at least this long. */
const FLOOR_KNEEL_MOVE_MS = 1150;
const FLOOR_BOX_HOLD_MS = 450;
const ZERO_ROOT = { x: 0, y: 0, z: 0, yaw: 0 };
const FLOOR_HOLD_MIN_MS = 350;
const FLOOR_HOLD_MAX_MS = 2400;
/** Rise-beat arm picks the carrying hand replaces (a named gesture keeps its pose). */
const FLOOR_CARRY_PICKS = /^(?:rest|reach_forward|point_forward|swing_forward|swing_back|cross_chest|c_.*)$/;
/** Leg picks a beat after a throw holds over from the throw's stride (it settles standing instead). */
const THROW_SETTLE_LEGS = new Set(['lunge_left', 'lunge_right', 'step_left_forward', 'step_right_forward', 'crouch', 'kick_right']);
const STANDING = new Set(['stand', 'stand_wide', 'step_left_forward', 'step_right_forward', 'tiptoe', 'kick_right', 'march', 'lunge_left', 'lunge_right', 'bounce', 'foot_tap_right', 'foot_tap_left']);
const FLOOR = new Set(['sit']);
/** Intermediate legs pose when changing level (standing <-> sitting/kneeling), or null. */
export function viaLegs(from: string, to: string): string | null {
  const v = viaLegsRaw(from, to);
  return v === from || v === to ? null : v;
}
/**
 * Engine-internal legs pose (not offered to System 1): seat near the floor, knees up, feet flat in front.
 * Going down to `sit` passes squat -> SEAT_TUCK -> sit (the seat lands before the legs extend); getting up reverses it.
 * Without it the squat -> sit blend swings the feet out while the hips are still high, so the hips rise and the
 * center of mass falls far behind the feet.
 */
export const SEAT_TUCK = '__seat_tuck';
const SEAT_TUCK_JOINTS: Partial<JointPose> = SEAT_TUCK_LEGS;
/**
 * The way into and out of the floor sit (docs/gen-bench.md "Low transitions", HUMANOID_SIT_PATH): down through the
 * squat and the seat tuck with the feet on their spots (the base moves back under the seat), the seat onto the floor
 * with the knees up and the feet flat (the hook), then the legs out one at a time, each lifted off the floor and set
 * down straight (the right one stays planted while the left goes out); up the same way reversed. Off
 * (HUMANOID_SIT_PATH=0): squat -> tuck -> sit on a fixed base, both heels dragged 69 cm along the floor.
 */
export const sitPathOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_SIT_PATH !== '0';
const SEAT_HOOK_LEG = { hip: [-125, 0, 6], knee: [82, 0, 0], ankle: [43, 0, -6] };
const SEAT_LIFT_LEG = { hip: [-125, 0, 6], knee: [60, 0, 0], ankle: [0, 0, -6] };
const SEAT_AIR_LEG = { hip: [-98, 0, 6], knee: [6, 0, 0], ankle: [0, 0, -6] };
const SEAT_LONG_LEG = { hip: [-90, 0, 6], knee: [10, 0, 0], ankle: [0, 0, -6] };
const seatLegs = (pelvis: number, l: typeof SEAT_HOOK_LEG, r: typeof SEAT_HOOK_LEG): Partial<JointPose> => ({
  hips: [pelvis, 0, 0],
  l_hip: l.hip as Euler, l_knee: l.knee as Euler, l_ankle: l.ankle as Euler,
  r_hip: [r.hip[0], 0, -r.hip[2]], r_knee: r.knee as Euler, r_ankle: [r.ankle[0], 0, -r.ankle[2]],
});
/** The sit path's engine-internal legs poses, in order from the seat tuck to the floor sit. */
const SEAT_STEPS: [string, Partial<JointPose>][] = [
  ['__seat_hook', seatLegs(0, SEAT_HOOK_LEG, SEAT_HOOK_LEG)],
  ['__seat_lift_l', seatLegs(0, SEAT_LIFT_LEG, SEAT_HOOK_LEG)],
  ['__seat_air_l', seatLegs(0, SEAT_AIR_LEG, SEAT_HOOK_LEG)],
  ['__seat_long_l', seatLegs(0, SEAT_LONG_LEG, SEAT_HOOK_LEG)],
  ['__seat_lift_r', seatLegs(0, SEAT_LONG_LEG, SEAT_LIFT_LEG)],
  ['__seat_air_r', seatLegs(0, SEAT_LONG_LEG, SEAT_AIR_LEG)],
];
const SEAT_STEP_LEGS = new Map(SEAT_STEPS);

/** Intermediate legs poses when changing level, in order (may include SEAT_TUCK). Empty when none. */
const FOURS_VIA_SQUAT = (l: string) => l !== 'all_fours';
export function viaPath(from: string, to: string): string[] {
  const p = viaPathRaw(from, to);
  // (not on the way to / from all fours: its via keys carry the base offsets of their own, posture.ts foursVia)
  if (!sitPathOn() || from === 'all_fours' || to === 'all_fours') return p;
  const steps = SEAT_STEPS.map(([n]) => n);
  if (FLOOR.has(to) && p[p.length - 1] === SEAT_TUCK) return [...p, ...steps];
  // (up from the sit to a kneel: the legs in and up onto the feet through the squat, not by way of standing)
  if (FLOOR.has(from) && to.startsWith('kneel') && !p.length) return [...steps].reverse().concat([SEAT_TUCK, 'squat']);
  if (FLOOR.has(from) && p[0] === SEAT_TUCK) return [...steps].reverse().concat(p);
  return p;
}
/** A via path of the sit (HUMANOID_SIT_PATH): its keys are anchored on the feet / seat they keep on the floor. */
export const isSitPath = (via: readonly string[]): boolean => via.some((v) => SEAT_STEP_LEGS.has(v));
function viaPathRaw(from: string, to: string): string[] {
  // all fours from / to standing or crouching: a squat with the hands down in front; from / to kneeling up: sitting
  // back on the heels with the hands down (compile's via loop, posture.ts handsDownVia / heelSitVia, foursVia)
  if (from !== to && (to === 'all_fours' || from === 'all_fours')) {
    const other = to === 'all_fours' ? from : to;
    // (floor exits, docs/gen-bench.md "Clearance": onto one knee / off it through the tall kneel, to a sit / from it
    // through the squat and the seat tuck)
    if (floorExitOn() && (other === 'kneel_left' || other === 'kneel_right')) {
      const lift = KNEEL_LIFT[other === 'kneel_left' ? 'l' : 'r'];
      return to === 'all_fours' ? [`${lift}2`, `${lift}1`, `${lift}0`, KNEEL_UP, 'heel_sit'] : ['heel_sit', KNEEL_UP, `${lift}0`, `${lift}1`, `${lift}2`];
    }
    if (floorExitOn() && FLOOR.has(other)) return to === 'all_fours' ? [SEAT_TUCK, 'squat', 'heel_sit'] : ['heel_sit', 'squat', SEAT_TUCK];
    if (FOURS_VIA_SQUAT(other)) return to === 'all_fours' ? ['squat', 'heel_sit'] : ['heel_sit', 'squat'];
  }
  // (a squat to a sit and back: through the seat tuck, as from standing: the direct blend swung the feet out with the
  // hips still high, the centre of mass 49 cm behind the feet)
  if (floorExitOn() && ((from === 'squat' && FLOOR.has(to)) || (to === 'squat' && FLOOR.has(from)))) return [SEAT_TUCK];
  const v = viaLegs(from, to);
  if (!v) return [];
  if (FLOOR.has(to) && !FLOOR.has(from)) return [v, SEAT_TUCK];
  if (FLOOR.has(from) && !FLOOR.has(to)) return [SEAT_TUCK, v];
  return [v];
}
function viaLegsRaw(from: string, to: string): string | null {
  if (from === to) return null;
  if (FLOOR.has(to) && !FLOOR.has(from)) return 'squat';
  if (FLOOR.has(from) && !FLOOR.has(to)) return to.startsWith('kneel') ? null : 'squat';
  if (to.startsWith('kneel') && STANDING.has(from)) return 'crouch';
  if (from.startsWith('kneel') && STANDING.has(to)) return 'crouch';
  // all fours from / to standing: through the half crouch (the knees go down before the trunk tips over the hands)
  if (to === 'all_fours' && STANDING.has(from)) return 'crouch';
  if (from === 'all_fours' && STANDING.has(to)) return 'crouch';
  return null;
}

export function composePose(poses: Partial<Record<BodyPart, string>>, warnings?: string[]): { joints: JointPose; parts: Record<BodyPart, LibraryPose> } {
  const joints = restJoints();
  const parts = {} as Record<BodyPart, LibraryPose>;
  for (const part of BODY_PARTS) {
    const name = poses[part] ?? DEFAULT_POSE[part];
    if (!getPose(part, name)) warnings?.push(`unknown ${part} pose "${name}", using "${DEFAULT_POSE[part]}"`);
    const p = getPoseOrDefault(part, name);
    parts[part] = p;
    for (const j of PART_JOINTS[part]) {
      const e = p.joints[j];
      if (e) joints[j] = [...e];
    }
  }
  // a whole-body floor posture (all fours, posture.ts): the trunk, head and free arms follow the legs
  if (parts.legs.posture) return { joints: applyPosture(clampJointsOf(joints), Object.fromEntries(BODY_PARTS.map((q) => [q, parts[q].name])) as Record<BodyPart, string>), parts };
  return { joints: clampJointsOf(joints), parts };
}

export function clampJointsOf(j: JointPose): JointPose {
  const out = {} as JointPose;
  for (const n of JOINTS) out[n] = clampEuler(n, j[n]);
  return out;
}

/**
 * PLATEAU's anticipation and overshoot (docs/gen-bench.md "Flow"): the joints that carry the move (their own travel at
 * least PLATEAU_DOF.mainShare of the largest joint's) take the blend at t (extrapolated: they reverse); the others go
 * `through` of their own way there and on, so they do not stop on the key (the whole pose used to reverse together).
 */
export const PLATEAU_DOF = { mainShare: 0.35, antThrough: 0.06, overThrough: 0.95 };
/**
 * Moving holds (docs/gen-bench.md "Flow"): a generic clip's hold after a plain arrival drifts on `share` of the
 * arrival's last segment per joint (at most maxDeg; not the hips and legs: the feet stay planted), eased in and out,
 * and the pose held is the drifted one. HUMANOID_MOVING_HOLD=0 (read at call time) restores the exact hold.
 */
export const MOVING_HOLD = { share: 0.05, maxDeg: 3, minHoldMs: 200 };
export const movingHoldOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_MOVING_HOLD === '1';
const DRIFT_SKIP = new Set<JointName>(['hips', 'l_hip', 'l_knee', 'l_ankle', 'r_hip', 'r_knee', 'r_ankle']);
/** The arrival pose `b` carried on along prev -> b (MOVING_HOLD), clamped to the limits and kept out of the torso. */
export function driftPose(prev: JointPose, b: JointPose): JointPose | undefined {
  const qa = new Quaternion(), qb = new Quaternion(), q = new Quaternion();
  const out = { ...b } as JointPose;
  let any = false;
  for (const j of JOINTS) {
    if (DRIFT_SKIP.has(j)) continue;
    eulerToQuat(prev[j], qa);
    eulerToQuat(b[j], qb);
    const deg = (2 * Math.acos(Math.min(1, Math.abs(qa.dot(qb)))) * 180) / Math.PI;
    if (deg < 0.5) continue;
    const f = Math.min(MOVING_HOLD.share, MOVING_HOLD.maxDeg / deg);
    out[j] = clampEuler(j, quatToEuler(slerpExt(qa, qb, 1 + f, q)));
    any = true;
  }
  return any ? guardArms(out, b) : undefined;
}
export function mainMoverBlend(a: JointPose, b: JointPose, t: number, through: number): JointPose {
  const ext = blendJoints(a, b, t), go = blendJoints(a, b, through);
  const qa = new Quaternion(), qb = new Quaternion();
  const travel = JOINTS.map((j) => { eulerToQuat(a[j], qa); eulerToQuat(b[j], qb); return 2 * Math.acos(Math.min(1, Math.abs(qa.dot(qb)))); });
  const top = Math.max(...travel);
  const out = {} as JointPose;
  JOINTS.forEach((j, i) => { out[j] = top > 0 && travel[i] >= PLATEAU_DOF.mainShare * top ? ext[j] : go[j]; });
  return out;
}

/** Per-joint quaternion blend (t outside [0,1] extrapolates), clamped to joint limits. */
export function blendJoints(a: JointPose, b: JointPose, t: number): JointPose {
  const out = {} as JointPose;
  const qa = new Quaternion();
  const qb = new Quaternion();
  for (const j of JOINTS) {
    eulerToQuat(a[j], qa);
    eulerToQuat(b[j], qb);
    out[j] = clampEuler(j, quatToEuler(slerpExt(qa, qb, t)));
  }
  return out;
}

/**
 * A strike carried past its pose (strike.ts STRIKE.past): each arm joint turned on along its own a -> b rotation by
 * that share of it, at most STRIKE.pastMaxDeg and never past STRIKE.pastTotalDeg in all (a rotation near 180 deg would
 * turn the shorter way round); the rest as b.
 */
export function strikePast(a: JointPose, b: JointPose): JointPose {
  const out = { ...b };
  const qa = new Quaternion(), qb = new Quaternion();
  for (const j of [...PART_JOINTS.left_arm, ...PART_JOINTS.right_arm]) {
    eulerToQuat(a[j], qa); eulerToQuat(b[j], qb);
    const th = (qa.angleTo(qb) * 180) / Math.PI;
    if (th < 1) continue;
    const f = Math.min(STRIKE.past, STRIKE.pastMaxDeg / th, Math.max(0, (STRIKE.pastTotalDeg - th) / th));
    if (f > 0.005) out[j] = clampEuler(j, quatToEuler(slerpExt(qa, qb, 1 + f)));
  }
  // an arm carried out of its feasible range (the anatomy pass would project it back) stays on its pose
  const worst = (p: JointPose, side: 'l' | 'r') => jointViolations(p, 0.5).filter((v) => v.joint.startsWith(`${side}_`)).reduce((m, v) => Math.max(m, v.excess), 0);
  for (const side of ['l', 'r'] as const) if (worst(out, side) > worst(b, side) + 2) for (const j of PART_JOINTS[side === 'l' ? 'left_arm' : 'right_arm']) out[j] = b[j];
  return out;
}

/**
 * Range-safe in-betweens (generic clips, docs/gen-bench.md "Smooth clearance"; HUMANOID_MID_RANGE=0, read at call time,
 * restores the per-joint blend): a hop's apex, a step's mid key and a level change's via keys were the per-joint Euler
 * blend of the beat's ends. Between two far-apart shoulder poses that blend left the joint's range ("right shoulder
 * raised 105 deg back", 54 deg past it: dance_free@9102's step into raise_overhead, victory_dance's hops, lava's hop
 * into a custom arm), and the anatomy pass projected the key back by that much. Each joint group (an arm, the trunk,
 * the neck and head, a leg) whose blend is out of range by more than MID_RANGE_TOL takes the anatomical in-between
 * (the bone direction on its great circle / round the shoulder's cone, the twist through the feasible interval).
 */
export const midRangeOn = (): boolean => process.env.HUMANOID_MID_RANGE !== '0';
/** The idle sway keeps a generic clip's ball joints in range (idle.ts IdleSpec.feasible): HUMANOID_IDLE_RANGE=0 restores it. */
export const idleRangeOn = (): boolean => process.env.HUMANOID_IDLE_RANGE !== '0';
/** The idle arm sway's gates off a smoothed per-clip track (idle.ts IdleSpec.smoothGate): HUMANOID_IDLE_GATE=0 restores the per-frame gates. */
export const idleGateOn = (): boolean => process.env.HUMANOID_IDLE_GATE !== '0';
const MID_RANGE_TOL = 5;
const MID_GROUPS: readonly (readonly JointName[])[] = [
  ['l_shoulder', 'l_elbow', 'l_wrist'], ['r_shoulder', 'r_elbow', 'r_wrist'], ['hips', 'spine', 'chest'], ['neck', 'head'],
  ['l_hip', 'l_knee', 'l_ankle'], ['r_hip', 'r_knee', 'r_ankle'],
];
export function midBlend(a: JointPose, b: JointPose, t: number, safe: boolean): JointPose {
  const e = blendJoints(a, b, t);
  if (!safe || t <= 0 || t >= 1) return e;
  const bad = new Set(jointViolations(e, MID_RANGE_TOL).map((v) => v.joint));
  if (!bad.size) return e;
  const an = anatomicalBlend(a, b, t, 0.5, { detour: true });
  for (const g of MID_GROUPS) if (g.some((j) => bad.has(j))) for (const j of g) e[j] = an[j];
  return e;
}

/** Slerp that also extrapolates for t < 0 or t > 1 (shortest path). */
export function slerpExt(a: Quaternion, b: Quaternion, t: number, out = new Quaternion()): Quaternion {
  let bx = b.x, by = b.y, bz = b.z, bw = b.w;
  let cos = a.x * bx + a.y * by + a.z * bz + a.w * bw;
  if (cos < 0) { cos = -cos; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  let wa: number, wb: number;
  if (cos > 0.9995) { wa = 1 - t; wb = t; }
  else {
    const th = Math.acos(Math.min(1, cos));
    const s = Math.sin(th);
    wa = Math.sin((1 - t) * th) / s;
    wb = Math.sin(t * th) / s;
  }
  out.set(a.x * wa + bx * wb, a.y * wa + by * wb, a.z * wa + bz * wb, a.w * wa + bw * wb);
  return out.normalize();
}

function lerp(a: number, b: number, t: number) { return a + (b - a) * t; }
function blendBase(a: BaseRoot, b: BaseRoot, t: number): BaseRoot {
  return { x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t), yaw: lerp(a.yaw, b.yaw, t) };
}

/** A foot point (toe / heel) within this of the floor stands on it (the sit path's anchors). */
const SIT_PLANT_Y = 0.025;
/** The base under `c` that keeps on their spots the feet that stand in both `a` and `c` (the toe if it is down in both,
 *  else the heel); where one leg moves and the other does not, only the other (the seat's base when none stands). */
function anchoredBase(a: State, c: State): BaseRoot {
  const fa = fkFull(a.joints, rootOf(a)), fc = fkFull(c.joints, rootOf({ ...c, base: a.base }));
  const pt = (f: ReturnType<typeof fkFull>, s: 'l' | 'r', o: readonly number[]) => new Vector3(o[0], o[1], o[2]).applyQuaternion(f.rot[`${s}_ankle`]).add(f.pos[`${s}_ankle`]);
  const moved = (s: 'l' | 'r') => (['hip', 'knee', 'ankle'] as const).some((n) => a.joints[`${s}_${n}`].some((v, i) => Math.abs(v - c.joints[`${s}_${n}`][i]) > 3));
  const legs = (['l', 'r'] as const).filter((s) => moved(s));
  let dx = 0, dz = 0, n = 0;
  for (const s of legs.length === 1 ? (['l', 'r'] as const).filter((q) => q !== legs[0]) : (['l', 'r'] as const)) {
    for (const o of [FOOT_TOE, FOOT_HEEL]) {
      const pa = pt(fa, s, o), pc = pt(fc, s, o);
      if (pa.y >= SIT_PLANT_Y || pc.y >= SIT_PLANT_Y) continue;
      dx += pa.x - pc.x; dz += pa.z - pc.z; n++;
      break;
    }
  }
  return n ? { x: a.base.x + dx / n, z: a.base.z + dz / n, yaw: a.base.yaw } : { ...a.base };
}
/** The sit path's keys (HUMANOID_SIT_PATH): each via state on the base that keeps its planted feet (anchoredBase), two
 *  anchored in-betweens per pair, and each pair's share of the move by the hands' / knees' / feet's travel. */
function planSitPath(from: State, targetJ: JointPose, via: readonly string[], safeMid: boolean): { keys: { s: State; u: number; i: number }[]; end: BaseRoot; minMs: number } {
  const st: State[] = [from, ...via.map((v, k): State => ({ joints: withLegs(midBlend(from.joints, targetJ, (k + 1) / (via.length + 1), safeMid), v), base: from.base, lift: 0 })), { joints: targetJ, base: from.base, lift: 0 }];
  for (let i = 1; i < st.length; i++) st[i] = { ...st[i], base: anchoredBase(st[i - 1], st[i]) };
  const TRAVEL = ['hips', 'l_wrist', 'r_wrist', 'l_knee', 'r_knee', 'l_ankle', 'r_ankle'] as const;
  const dist = st.slice(1).map((c, i) => { const wa = fk(st[i].joints, rootOf(st[i])), wc = fk(c.joints, rootOf(c)); return Math.max(...TRAVEL.map((j) => Math.hypot(wa[j][0] - wc[j][0], wa[j][1] - wc[j][1], wa[j][2] - wc[j][2]))); });
  const w = dist.map((d) => Math.max(0.12, d));
  const tot = w.reduce((x, y) => x + y, 0);
  const keys: { s: State; u: number; i: number }[] = [];
  let acc = 0;
  st.slice(1).forEach((c, i) => {
    const a = st[i];
    for (const u of [1 / 3, 2 / 3]) {
      const m: State = { joints: blendJoints(a.joints, c.joints, u), base: a.base, lift: 0 };
      keys.push({ s: { ...m, base: anchoredBase(a, m) }, u: (acc + w[i] * u) / tot, i });
    }
    acc += w[i];
    if (i < st.length - 2) keys.push({ s: c, u: acc / tot, i: -1 });
  });
  return { keys, end: st[st.length - 1].base, minMs: Math.round((tot / 1.2) * 1000) };
}

function applyRootMove(base: BaseRoot, move: RootMove): BaseRoot {
  const r = (base.yaw * Math.PI) / 180;
  const fwd = [Math.sin(r), Math.cos(r)];
  const left = [Math.cos(r), -Math.sin(r)];
  switch (move) {
    case 'step_forward': return { ...base, x: base.x + fwd[0] * STEP_M, z: base.z + fwd[1] * STEP_M };
    case 'step_back': return { ...base, x: base.x - fwd[0] * STEP_M, z: base.z - fwd[1] * STEP_M };
    case 'step_left': return { ...base, x: base.x + left[0] * STEP_M, z: base.z + left[1] * STEP_M };
    case 'step_right': return { ...base, x: base.x - left[0] * STEP_M, z: base.z - left[1] * STEP_M };
    case 'turn_left': return { ...base, yaw: base.yaw + TURN_DEG };
    case 'turn_right': return { ...base, yaw: base.yaw - TURN_DEG };
    default: return { ...base };
  }
}

// ---------- Jumps (docs/transitions.md "Jumps") ----------
/**
 * Physically staged jumps: countermovement crouch, push-off, ballistic flight, landing absorption, measured on the CMU
 * jumps (16_01: ~500 ms crouch of 18 cm, ~200 ms push-off, flight a parabola under gravity, ~150 ms landing bend,
 * pelvis acceleration within ~15 m/s^2). false = the keyed rise / 100 ms apex hang / fall (env HUMANOID_JUMP=0).
 */
export const JUMP_STAGING = { physical: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_JUMP !== '0' };
const GRAVITY = 9.81;
/** Countermovement (the crouch): this share of the airborne transition time, clamped (ms). */
export const JUMP_CROUCH: { share: number; min: number; max: number } = { share: 0.7, min: 280, max: 600 };
/** Deepest landing knee bend, as a share of the crouch (real: about half the countermovement). */
export const JUMP_LAND_BEND = 0.6;
/** Landing absorption time (ms; real CMU 16_01: ~150 ms from touch-down to the lowest point). */
export const JUMP_LAND_MS = 150;
const JUMP_KEY_MS = 1000 / 30;
/**
 * Recovery after the last jump of a clip (ms from the lowest point back to standing). CMU jump landings followed by
 * >1 s on the ground (17, aggregate) rise from the lowest point 25 / 50 / 75 / 90% of the way back to standing in
 * ~110 / 290 / 520 / 570 ms (wide spread): a quick start out of the bend, a long settle into the stand.
 */
export const JUMP_RISE_MS = 750;
const UPPER_JOINTS = JOINTS.filter((j) => !PART_JOINTS.legs.includes(j));
/** Rise profile: velocity ~ s (1 - s)^2 (starts from rest, peaks a third of the way, settles in with zero jerk). */
/** A return to rest after the last jump starts this share into the rise (the arms come down while the legs straighten). */
export const JUMP_RETURN_LEAD = 0.3;
export const jumpRiseCurve = (s: number) => { const x = Math.min(1, Math.max(0, s)); return x * x * (6 - 8 * x + 3 * x * x); };

export interface JumpFrame { t: number; joints: JointPose; base: { x: number; z: number; yaw: number }; lift: number; role?: 'apex' | 'land' | 'recover' }

/** Leg extension (crouch 0 -> stand 1) at take-off and touch-down: the knees finish extending in the air, as real ones do. */
export const JUMP_TAKEOFF_EXT = 0.8;
/** (HUMANOID_TUCK_AIR) The fastest a knee / foot moves into and out of a jump's tuck (m/s, the sin^2 profile's peak). */
export const TUCK_MAX_SPEED = 3.6;
/** A jump flies long enough for its tuck (planJump; docs/gen-bench.md "Low transitions"; env HUMANOID_TUCK_AIR=0: as before). */
export const tuckAirOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_TUCK_AIR !== '0';

/**
 * A jump from the crouch (`prep`, the countermovement's end) to `target` (airborne legs, lift `liftApex` at the apex)
 * and back down, as dense frames (ms from the crouch). The pelvis height is the master curve:
 *   push-off:  from rest to the take-off speed at constant acceleration; feet planted, the legs extend along the
 *              crouch -> stand line to match it (to JUMP_TAKEOFF_EXT, not locked straight: no knee singularity)
 *   flight:    a parabola under gravity; the knees finish extending (decelerating to straight), tuck to the target
 *              legs at the apex, untuck, and bend again to the take-off extension at touch-down (mirror image), so
 *              the leg path is C1; the lift is what the pelvis curve leaves above the grounded height
 *   landing:   from the touch-down speed to rest at constant deceleration in JUMP_LAND_MS, feet planted
 * The upper body moves from the crouch to the target by the apex; the root travels from `from` to `to` during the
 * flight. Returns the frames and the landed pose (target upper body, legs bent by the landing), and `rise`: the frames
 * after the landing that stand back up out of the bend (pelvis height on jumpRiseCurve over JUMP_RISE_MS), for a jump
 * that ends the clip.
 */
export function planJump(prep: JointPose, target: JointPose, from: BaseRoot, to: BaseRoot, liftApex: number, opts?: { armPath?: boolean; armStretch?: number }): { frames: JumpFrame[]; land: JointPose; rise: JumpFrame[] } {
  const Z = { x: 0, y: 0, z: 0, yaw: 0 };
  const gO = (j: JointPose) => groundOffset(j, Z);
  const legsOf = (upper: JointPose, legs: JointPose): JointPose => {
    const o = { ...upper };
    for (const j of PART_JOINTS.legs) o[j] = legs[j];
    return o;
  };
  const crouchJ = prep, standJ = withLegs(prep, 'stand');
  const line = (u: number) => blendJoints(crouchJ, standJ, u); // legs on the crouch -> stand line (upper = prep)
  const tuckOf = (w: number) => blendJoints(standJ, legsOf(standJ, target), w);
  const U0 = JUMP_TAKEOFF_EXT;
  const yC = gO(line(0)), yTo = gO(line(U0));
  let h = Math.max(0.05, gO(legsOf(standJ, target)) + liftApex - yTo);
  let v = Math.sqrt(2 * GRAVITY * h);
  let Tf = ((2 * v) / GRAVITY) * 1000;
  const Tp = Math.min(350, Math.max(120, ((2 * Math.max(0.02, yTo - yC)) / v) * 1000));
  // the line parameter whose grounded pelvis height is y (bisection: gO rises along the line)
  const solveU = (y: number, lo0: number, hi0: number): number => {
    let lo = lo0, hi = hi0;
    if (y <= gO(line(lo))) return lo;
    if (y >= gO(line(hi))) return hi;
    for (let k = 0; k < 20; k++) { const m = (lo + hi) / 2; if (gO(line(m)) < y) lo = m; else hi = m; }
    return (lo + hi) / 2;
  };
  // landing: stop from the touch-down speed in JUMP_LAND_MS at constant deceleration; the knees bend as deep as that
  // takes (at most JUMP_LAND_BEND of the crouch)
  const UL = solveU(yTo - (v * JUMP_LAND_MS) / 2000, 1 - JUMP_LAND_BEND, U0);
  const yL = gO(line(UL));
  const Ta = Math.min(350, Math.max(80, ((2 * Math.max(0.005, yTo - yL)) / v) * 1000));
  // knee extension speed at take-off (line units per ms): the slope of the grounded height there
  const eps = 0.01;
  const slope = Math.max(1e-4, (gO(line(U0)) - gO(line(U0 - eps))) / eps);
  let omega = v / 1000 / slope;
  let Te = Math.min(Tf * 0.3, (2 * (1 - U0)) / omega); // knees decelerate to straight in the air
  if (tuckAirOn()) {
    // (HUMANOID_TUCK_AIR) a jump that tucks the legs flies long enough for the tuck: the knees and feet go up and back
    // down in the flight between the extensions at no more than TUCK_MAX_SPEED (a low jump folded and unfolded them in
    // 0.14 s each way, the knees at 5.7 m/s); the jump goes higher instead
    const fs = fkFull(standJ, Z), ft = fkFull(legsOf(standJ, target), Z);
    const D = Math.max(...(['l_knee', 'r_knee', 'l_ankle', 'r_ankle'] as const).map((j) => fs.pos[j].clone().sub(fs.pos.hips).distanceTo(ft.pos[j].clone().sub(ft.pos.hips))));
    const need = (Math.PI * D * 1000) / TUCK_MAX_SPEED;
    for (let k = 0; k < 6 && Tf - 2 * Te < need; k++) {
      Tf = need + 2 * Te;
      v = (GRAVITY * Tf) / 2000; h = (v * v) / (2 * GRAVITY);
      omega = v / 1000 / slope; Te = Math.min(Tf * 0.3, (2 * (1 - U0)) / omega);
    }
  }
  const tApex = Tp + Tf / 2;
  // (the anatomical in-between where the slerp's short way is impossible: anatomy/feasible.ts blendPath)
  const upperPath = blendPath(prep, target, opts?.armPath ? { detour: true } : undefined);
  // (the played-speed guard's stretch: the upper body arrives later, at most at the touch-down)
  const tArm = opts?.armStretch ? Math.min(Tp + Tf, tApex * opts.armStretch) : tApex;
  const upperAt = (t: number) => { const s = Math.min(1, Math.max(0, t / tArm)); const u = s * s * (3 - 2 * s); return upperPath ? upperPath(u) : blendJoints(prep, target, u); };
  const base = (f: number) => ({ x: from.x + (to.x - from.x) * f, z: from.z + (to.z - from.z) * f, yaw: from.yaw + (to.yaw - from.yaw) * f });
  const legsInAir = (tau: number): JointPose => {
    if (tau <= Te) { const x = tau / Te; return line(U0 + (1 - U0) * (1 - (1 - x) * (1 - x))); }
    if (tau >= Tf - Te) { const x = (Tf - tau) / Te; return line(U0 + (1 - U0) * (1 - (1 - x) * (1 - x))); }
    return tuckOf(Math.sin((Math.PI * (tau - Te)) / (Tf - 2 * Te)) ** 2);
  };
  const frames: JumpFrame[] = [];
  const times = (t0: number, t1: number) => { const n = Math.max(1, Math.round((t1 - t0) / JUMP_KEY_MS)); return Array.from({ length: n }, (_, k) => t0 + ((t1 - t0) * (k + 1)) / n); };
  // push-off: y = yC + (yTo - yC) s^2
  for (const t of times(0, Tp)) {
    const s = t / Tp;
    frames.push({ t, joints: legsOf(upperAt(t), line(solveU(yC + (yTo - yC) * s * s, 0, U0))), base: base(0), lift: 0 });
  }
  // flight: y = yTo + v tau - g tau^2 / 2, apex exactly on a frame
  const fl = [...times(Tp, tApex), ...times(tApex, Tp + Tf)];
  for (const t of fl) {
    const tau = t - Tp;
    const joints = legsOf(upperAt(t), legsInAir(tau));
    const y = yTo + (v * tau) / 1000 - (GRAVITY * (tau / 1000) ** 2) / 2;
    const apex = Math.abs(t - tApex) < 1e-6;
    frames.push({ t, joints, base: base(tau / Tf), lift: t >= Tp + Tf - 1e-6 ? 0 : Math.max(0, y - gO(joints)), ...(apex ? { role: 'apex' as const } : {}) });
  }
  // landing: y = yL + (yTo - yL) (1 - s)^2
  for (const t of times(Tp + Tf, Tp + Tf + Ta)) {
    const s = (t - Tp - Tf) / Ta;
    frames.push({ t, joints: legsOf(target, line(solveU(yL + (yTo - yL) * (1 - s) * (1 - s), UL, U0))), base: base(1), lift: 0 });
  }
  const land = legsOf(target, line(UL));
  frames[frames.length - 1] = { ...frames[frames.length - 1], joints: land, role: 'land' };
  // recovery: out of the bend back to standing, the pelvis on jumpRiseCurve (feet planted, upper body held)
  const tL = Tp + Tf + Ta, yS = gO(line(1));
  const rise: JumpFrame[] = times(tL, tL + JUMP_RISE_MS).map((t) => {
    const g = jumpRiseCurve((t - tL) / JUMP_RISE_MS);
    return { t, joints: legsOf(target, line(g >= 1 ? 1 : solveU(yL + (yS - yL) * g, UL, 1))), base: base(1), lift: 0 };
  });
  rise[rise.length - 1] = { ...rise[rise.length - 1], joints: legsOf(target, standJ), role: 'recover' };
  return { frames, land, rise };
}

// ---------- Kicks (docs/kick.md) ----------
/**
 * Physically staged kicks: a kick legs pose (one hip flexed high, the other leg standing) is played as a real kick,
 * not a pose held in the air. Measured on the real front kicks in the library (CMU 143_24 right kick, Bandai
 * kick_normal; mocap.cs.cmu.edu, NSF EIA-0196217): the hip swings back ~10 deg / the knee cocks ~+40-55 deg about
 * 330 ms before the hip's peak, the hip snaps through ~50 deg in 70-130 ms with the knee extending, the peak
 * (follow-through) hangs ~70 ms, the knee folds back ~+35 deg ~200 ms after the peak and the foot is down ~330 ms
 * after it (wind-up to foot down ~1 s). false = the old staging (move into the pose, hold it; env HUMANOID_KICK=0).
 */
export const KICK_STAGING = { physical: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_KICK !== '0' };
/** Kick phase times (ms after the wind-up's end, the back-swing peak): chamber, contact, peak, retract, approach, down. */
export const KICK_PHASES = { chamber: 170, contact: 250, peak: 360, hang: 460, retract: 640, approach: 760, down: 860 };
/** Wind-up (rest -> back-swing peak) as a share of the beat's move time, clamped (ms; CMU 143_24 ~330 ms). */
export const KICK_WINDUP: { share: number; min: number; max: number } = { share: 0.5, min: 260, max: 420 };
/** Longest hold after the foot is down (the script's hold of "the kick" is not a leg held in the air). */
export const KICK_HOLD_MAX_MS = 300;
/** Upper body after the kick: this share of the way back from the kick pose to where it started (the arms relax). */
export const KICK_RELAX = 0.35;
/** Clearance of the kicking foot over the support foot's sole between the wind-up and the foot's approach (m). */
export const KICK_CLEAR_M = 0.04;
/**
 * A kick starts from standing legs (the foot comes back down to the same stance) or from another stance on both feet
 * with the pelvis at least KICK_FROM_PELVIS_M up (a ready crouch, a custom wide stance: the kick rises out of it and
 * the foot comes down to standing). Not from sitting / kneeling / a squat (no support leg to kick from).
 */
export const KICK_FROM_PELVIS_M = 0.65;
export function canKickFrom(j: JointPose): boolean {
  if (kickSide(j) !== undefined || Math.abs(footLow(j, 'l') - footLow(j, 'r')) > 0.04) return false;
  const root = { x: 0, y: groundOffset(j, { x: 0, y: 0, z: 0, yaw: 0 }), z: 0, yaw: 0 };
  return fk(j, root).hips[1] >= KICK_FROM_PELVIS_M;
}

/** A throw strides from a custom stance with the pelvis up (a wide or staggered wind-up stance, one foot a little off
 * the floor: the throw plants both feet itself); not from a kneel / sit / squat or a raised leg. */
function canThrowStepFrom(j: JointPose): boolean {
  if (kickSide(j) !== undefined) return false;
  const root = { x: 0, y: groundOffset(j, { x: 0, y: 0, z: 0, yaw: 0 }), z: 0, yaw: 0 };
  return Math.abs(footLow(j, 'l') - footLow(j, 'r')) <= 0.15 && fk(j, root).hips[1] >= KICK_FROM_PELVIS_M;
}

/** Height of a foot's lowest point (heel / toe) with the root at the origin. */
function footLow(j: JointPose, side: 'l' | 'r'): number {
  return Math.min(...contactPoints(fkFull(j, { x: 0, y: 0, z: 0, yaw: 0 })).filter((p) => p.name === `${side}_heel` || p.name === `${side}_toe`).map((p) => p.y));
}

/** The kicking side of a legs pose: one hip flexed past 50 deg, its foot 25 cm+ above the other (standing) foot. */
export function kickSide(legs: JointPose): 'l' | 'r' | undefined {
  for (const [k, s] of [['r', 'l'], ['l', 'r']] as const) {
    if (legs[`${k}_hip`][0] < -50 && legs[`${s}_hip`][0] > -20 && legs[`${s}_knee`][0] < 30 && footLow(legs, k) - footLow(legs, s) > 0.25) return k;
  }
  return undefined;
}

export interface KickFrame { t: number; joints: JointPose; peak?: boolean }

/**
 * A kick from `from` to the kick pose `target` and down into `stance` (legs only; default: `from`'s legs), as dense
 * frames (ms from the kick's start). Legs: back-swing (hip extends, knee cocks, the support knee softens) -> chamber
 * (thigh forward, shank lagging) -> contact (foot low, knee extending) -> peak (follow-through past the pose's hip
 * angle) -> the knee folds back while the hip drops -> foot down in the stance. Upper body: a small counter wind-up,
 * the kick pose from the contact through the hang, then KICK_RELAX of the way back. Scalar channels are monotone
 * cubics through the phases (C1, no overshoot); whole joints move on quaternion paths.
 */
export function planKick(from: JointPose, target: JointPose, windupMs: number, stance?: JointPose): { frames: KickFrame[]; landed: JointPose; peakMs: number; durationMs: number } {
  const k = kickSide(target) ?? 'r';
  const s = k === 'r' ? 'l' : 'r';
  const kh = `${k}_hip` as const, kk = `${k}_knee` as const, ka = `${k}_ankle` as const;
  const sh = `${s}_hip` as const, sk = `${s}_knee` as const, sa = `${s}_ankle` as const;
  const end = { ...from } as JointPose;
  if (stance) for (const n of PART_JOINTS.legs) end[n] = [...stance[n]];
  const Ht = target[kh][0], Kt = target[kk][0];
  const B = windupMs, P = KICK_PHASES;
  // the support knee softens (a crouch before the kick rises to it: the crouch was the load)
  const supportK = Math.min(25, Math.max(from[sk][0], 12));
  // [t, kick hip x, knee, ankle, support knee, upper-body progress]; progress 0..1 = from -> the kick pose (below 0: the
  // counter wind-up), 1..2 = the kick pose -> KICK_RELAX of the way back (one quaternion path per joint, no Euler wrap)
  const ph: Array<[number, number, number, number, number, number]> = [
    [0, from[kh][0], from[kk][0], from[ka][0], from[sk][0], 0],
    [B, 12, 50, 28, supportK, -0.12],
    [B + P.chamber, -18, 78, 30, supportK, 0.55],
    [B + P.contact, -38, 28, 20, supportK, 1],
    [B + P.peak, Ht - 8, Kt, target[ka][0], supportK, 1],
    [B + P.hang, Ht + 4, Kt + 8, target[ka][0], supportK, 1],
    [B + P.retract, Ht * 0.5, 55, 18, supportK, 2],
    [B + P.approach, -14, 30, 6, (supportK + end[sk][0]) / 2, 2],
    [B + P.down, end[kh][0], end[kk][0], end[ka][0], end[sk][0], 2],
  ];
  const upperAt = (p: number): JointPose => {
    if (p <= 1) return p < 0 ? guardArms(blendJoints(from, target, p), from) : blendJoints(from, target, p);
    const back = blendJoints(target, from, KICK_RELAX * (p - 1));
    return { ...back, neck: target.neck, head: target.head };
  };
  const times = ph.map((p) => p[0]);
  /** Monotone cubic Hermite through (times, v) (Fritsch-Carlson: zero tangents at the ends and at every local extremum,
   * capped at 3x the neighbouring secants, so a fast phase never overshoots past its neighbours). */
  const cubic = (v: number[], t: number): number => {
    let i = 0;
    while (i < times.length - 2 && t > times[i + 1]) i++;
    const h = times[i + 1] - times[i], u = Math.min(1, Math.max(0, (t - times[i]) / h));
    const sec = (j: number) => (v[j + 1] - v[j]) / (times[j + 1] - times[j]);
    const m = (j: number) => {
      if (j <= 0 || j >= v.length - 1 || (v[j] - v[j - 1]) * (v[j + 1] - v[j]) <= 0) return 0;
      const c = (v[j + 1] - v[j - 1]) / (times[j + 1] - times[j - 1]);
      return Math.sign(c) * Math.min(Math.abs(c), 3 * Math.min(Math.abs(sec(j - 1)), Math.abs(sec(j))));
    };
    const m0 = m(i), m1 = m(i + 1);
    const u2 = u * u, u3 = u2 * u;
    return (2 * u3 - 3 * u2 + 1) * v[i] + (u3 - 2 * u2 + u) * h * m0 + (-2 * u3 + 3 * u2) * v[i + 1] + (u3 - u2) * h * m1;
  };
  const chan = (i: number) => ph.map((p) => p[i]);
  const hipX = chan(1), knee = chan(2), ankle = chan(3), sKnee = chan(4), prog = chan(5);
  // a stance that already had the kicking foot lower (a weight shift onto it) is let go of over the wind-up / taken back
  // over the foot's approach
  const d0 = footLow(from, k) - footLow(from, s), d1 = footLow(end, k) - footLow(end, s);
  const sOff0 = from[sh][0] + 0.5 * from[sk][0] + from.hips[0], sOff1 = end[sh][0] + 0.5 * end[sk][0] + end.hips[0];
  const frameAt = (t: number): JointPose => {
    const u = upperAt(cubic(prog, t));
    const g = smooth01(t / Math.max(1, B + P.contact));
    const back = smooth01((t - B - P.retract) / (P.down - P.retract));
    // the legs' other channels (pelvis, hip side / twist) go to the kick pose's and on to the stance's
    const legs = slerpPose(slerpPose(from, target, g, PART_JOINTS.legs), end, back, PART_JOINTS.legs);
    const j = { ...legs } as JointPose;
    for (const n of UPPER_JOINTS) j[n] = u[n];
    j[kh] = [cubic(hipX, t), legs[kh][1], legs[kh][2]];
    j[kk] = [Math.max(0, cubic(knee, t)), 0, 0];
    j[ka] = [cubic(ankle, t), legs[ka][1], legs[ka][2]];
    // the support leg softens over its foot (the thigh takes half the knee bend, the shank the other half) and the foot
    // stays flat on the floor; the start / end stances' own hip angles fade out over the wind-up / in over the landing
    const sKn = cubic(sKnee, t);
    const sHip = -0.5 * sKn - j.hips[0] + sOff0 * (1 - smooth01(t / B)) + sOff1 * back;
    j[sh] = [sHip, legs[sh][1], legs[sh][2]];
    j[sk] = [sKn, 0, 0];
    j[sa] = [-(j[sh][0] + sKn + j.hips[0]), legs[sa][1], legs[sa][2]];
    // the support foot carries the body: the kicking foot never dips below it (its knee folds a little more, the foot
    // keeping its angle to the floor, as the support knee softens)
    let out = clampJointsOf(j);
    // (mid-kick the foot keeps KICK_CLEAR_M: the overlap lag and the sampling between frames must not scrape it)
    const inK = smooth01(t / B), outK = smooth01((t - B - P.approach) / (P.down - P.approach));
    const tol = 0.002 - KICK_CLEAR_M * inK * (1 - outK) - Math.min(0, d0) * (1 - inK) - Math.min(0, d1) * outK;
    for (let n = 0; n < 30 && footLow(out, k) < footLow(out, s) - tol; n++) {
      out[kk] = [out[kk][0] + 1.5, 0, 0];
      out[ka] = [out[ka][0] - 1.5, out[ka][1], out[ka][2]];
      out = clampJointsOf(out);
    }
    return out;
  };
  const tEnd = B + P.down;
  const landed = { ...upperAt(2) } as JointPose;
  for (const n of PART_JOINTS.legs) landed[n] = [...end[n]];
  // a 30 fps grid plus the phase times (the peak is a frame of its own: the beat's key moment)
  const ts = [...new Set([...Array.from({ length: Math.ceil(tEnd / JUMP_KEY_MS) }, (_, n) => Math.min(tEnd, Math.round((n + 1) * JUMP_KEY_MS))), ...times.slice(1)])].sort((x, y) => x - y);
  const frames: KickFrame[] = ts.filter((t, i) => i === ts.length - 1 || ts[i + 1] - t >= 8 || times.includes(t)).map((t) => ({ t, joints: t >= tEnd ? landed : frameAt(t), ...(t === B + P.peak ? { peak: true } : {}) }));
  return { frames, landed, peakMs: B + P.peak, durationMs: tEnd };
}

function withLegs(joints: JointPose, legsName: string): JointPose {
  const out = { ...joints };
  const L = legsName === SEAT_TUCK ? SEAT_TUCK_JOINTS : SEAT_STEP_LEGS.get(legsName);
  if (L) {
    for (const j of PART_JOINTS.legs) if (L[j]) out[j] = clampEuler(j, [...L[j]!]);
    return out;
  }
  const p = getPoseOrDefault('legs', legsName);
  for (const j of PART_JOINTS.legs) if (p.joints[j]) out[j] = clampEuler(j, [...p.joints[j]!]);
  return out;
}

export function addCycles(joints: JointPose, cycles: PoseCycle[], tMs: number, env = 1): JointPose {
  const out = { ...joints };
  for (const c of cycles) {
    const e = [...out[c.joint]] as [number, number, number];
    const w = Math.sin(2 * Math.PI * (tMs / c.periodMs + (c.phase ?? 0)));
    e[c.axis] += env * ((c.bias ?? 0) + c.amplitude * (c.shape === 'half' ? Math.max(0, w) : w));
    out[c.joint] = clampEuler(c.joint, e);
  }
  return out;
}

/** Smoothstep ramp-in over `ramp` ms at the start of a cycle hold and ramp-out at its end (1 in between). */
export function cycleEnvelope(tMs: number, dur: number, ramp: number): number {
  if (!(ramp > 0)) return 1;
  const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
  return ss(tMs / ramp) * ss((dur - tMs) / ramp);
}

const r3 = (v: number) => Math.round(v * 1000) / 1000 + 0;

// ---------- Arm/body collision guard for extrapolated keys ----------
/** Torso capsule (hips -> 40% of chest->neck) and head sphere used to keep extrapolated arms out of the body. */
const TORSO_R = 0.13;
const HEAD_R = 0.11;
const HEAD_ABOVE = 0.09;
type V3 = [number, number, number];
const vsub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
function segDist(p: V3, a: V3, b: V3): number {
  const ab = vsub(b, a);
  const l2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1;
  const t = Math.max(0, Math.min(1, (vsub(p, a)[0] * ab[0] + vsub(p, a)[1] * ab[1] + vsub(p, a)[2] * ab[2]) / l2));
  return Math.hypot(p[0] - a[0] - ab[0] * t, p[1] - a[1] - ab[1] * t, p[2] - a[2] - ab[2] * t);
}
/** Deepest penetration (m) of one arm's elbow/wrist into the torso capsule or head sphere; <= 0 means clear. */
export function armIntrusion(joints: JointPose, side: 'l' | 'r'): number {
  const w = fk(joints, { x: 0, y: 0, z: 0, yaw: 0 }) as Record<string, V3>;
  const top: V3 = [0, 1, 2].map((i) => w.chest[i] + (w.neck[i] - w.chest[i]) * 0.4) as V3;
  const nh = vsub(w.head, w.neck);
  const nl = Math.hypot(...nh) || 1;
  const hc: V3 = [0, 1, 2].map((i) => w.head[i] + (nh[i] * HEAD_ABOVE) / nl) as V3;
  let d = -Infinity;
  for (const j of [`${side}_elbow`, `${side}_wrist`]) {
    const p = w[j];
    d = Math.max(d, TORSO_R - segDist(p, w.hips, top), HEAD_R - Math.hypot(...vsub(p, hc)));
  }
  return d;
}
/**
 * Loop phase at which an overhead-circle arm (cycles.ts) arrives: of 8 candidate phases, the one whose straight
 * (slerped) path from the previous arm pose keeps the elbow and hand clearest of the head and torso, then the one with
 * the least shoulder rotation. (From crossed reins, a hand-out arrival twists the upper arm across the face.)
 */
export function circleEntryPhase(from: JointPose, target: JointPose, circle: OverheadCircle): number {
  const side = circle.arm === 'left_arm' ? 'l' : 'r';
  const sh = `${side}_shoulder` as JointName;
  let best = { phase: 0, score: Infinity };
  for (let k = 0; k < 8; k++) {
    const phase = k / 8;
    const to = { ...target, ...overheadCircleArm(circle.arm, phase, circle) } as JointPose;
    let worst = -Infinity;
    for (let i = 1; i < 8; i++) worst = Math.max(worst, armIntrusion(blendJoints(from, to, i / 8), side));
    const rot = eulerToQuat(from[sh], new Quaternion()).angleTo(eulerToQuat(to[sh], new Quaternion())) / Math.PI;
    const score = Math.max(0, worst) * 20 + rot;
    if (score < best.score - 1e-9) best = { phase, score };
  }
  return best.phase;
}
/** The circling arm starts below the shoulder (e.g. on the reins): it goes up through circleRaiseVia. */
export function circleRaiseNeeded(from: JointPose, circle: OverheadCircle): boolean {
  const side = circle.arm === 'left_arm' ? 'l' : 'r';
  const w = fk(from, { x: 0, y: 0, z: 0, yaw: 0 }) as Record<string, V3>;
  return w[`${side}_wrist`][1] < w[`${side}_shoulder`][1];
}
/**
 * Anticipation/overshoot keys extrapolate past the authored poses, which can swing an arm into the head or torso
 * (e.g. shrug -> raise_overhead overshoots the elbows into the head). For each arm that would intrude deeper than
 * the authored pose it is replaced by `safe` (the authored target / start pose for that arm).
 */
export function guardArms(candidate: JointPose, safe: JointPose): JointPose {
  let out = candidate;
  for (const side of ['l', 'r'] as const) {
    const dc = armIntrusion(candidate, side);
    if (dc <= 0.01 || dc <= armIntrusion(safe, side) + 0.01) continue;
    if (out === candidate) out = { ...candidate };
    for (const j of PART_JOINTS[side === 'l' ? 'left_arm' : 'right_arm']) out[j] = [...safe[j]] as typeof safe[typeof j];
  }
  return out;
}

/**
 * Joint ranges of a generic clip's layered pose (docs/gen-bench.md "Clearance"): a layer the engine adds on top of the
 * decided pose (the personality's exaggeration, the per-run variation) may not take a joint further outside its range
 * than the pose it was given. Per joint group (an arm's shoulder / elbow / wrist, the trunk, the neck), a group the
 * layer pushed out is pulled back toward `given` (3/4, 1/2, 1/4 of the layer's change, else none of it). The anatomy
 * pass projected such a pose anyway, but recorded it as the decision asking for it: victory_dance's V arm, 13 deg past
 * the shoulder's internal rotation after the broad style, 16-26 deg past under other run seeds (anatomically_impossible).
 * HUMANOID_ARM_RANGE=0 (read at call time) restores the old layers.
 */
export const armRangeOn = (): boolean => process.env.HUMANOID_ARM_RANGE !== '0';
const RANGE_GROUPS: JointName[][] = [['l_shoulder'], ['l_elbow'], ['l_wrist'], ['r_shoulder'], ['r_elbow'], ['r_wrist'], ['spine', 'chest'], ['neck', 'head']];
function groupExcess(p: JointPose, g: JointName[]): number {
  const sub: Partial<JointPose> = {};
  for (const j of g) sub[j] = p[j];
  return jointViolations(sub, 0.5).reduce((m, v) => Math.max(m, v.excess), 0);
}
export function keepInRange(layered: JointPose, given: JointPose, on: boolean): JointPose {
  if (!on || layered === given) return layered;
  let out = layered;
  for (const g of RANGE_GROUPS) {
    const e0 = groupExcess(given, g);
    if (groupExcess(layered, g) <= e0 + 0.5) continue;
    if (out === layered) out = { ...layered };
    let done = false;
    for (const f of [0.75, 0.5, 0.25]) {
      const cand = { ...out };
      for (const j of g) cand[j] = slerpEuler(given[j], layered[j], f);
      if (groupExcess(cand, g) <= e0 + 0.5) { for (const j of g) out[j] = cand[j]; done = true; break; }
    }
    if (!done) for (const j of g) out[j] = [...given[j]] as Euler;
  }
  return out;
}

/** Parts whose amplitude a script intensity can scale (legs never: grounding, seat and step poses stay exact). */
export const INTENSITY_PARTS = ['head', 'spine', 'left_arm', 'right_arm'] as const;
/** Fraction of a pose's displacement from rest played at intensity 0 (1 at intensity 1). */
export const INTENSITY_MIN_FACTOR = 0.4;
/** Script intensity (0..1, clamped) -> amplitude factor in [INTENSITY_MIN_FACTOR, 1]. Never above 1: no new extremes. */
export function intensityFactor(v: number): number {
  const x = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
  return INTENSITY_MIN_FACTOR + (1 - INTENSITY_MIN_FACTOR) * x;
}
/**
 * Scale each part's pose toward rest by its intensity factor (per-joint slerp from `rest`, joint-clamped). Rest poses
 * and cyclic poses (wave, nod, beckon...) are played in full; an arm that would intrude into the body more than the
 * full pose falls back to the full pose (guardArms). Returns `target` itself when nothing changes.
 */
export function applyIntensity(target: JointPose, rest: JointPose, poses: Record<BodyPart, string>, intensity: Partial<Record<BodyPart, number>>): JointPose {
  let out: JointPose | undefined;
  for (const part of INTENSITY_PARTS) {
    const v = intensity[part];
    if (v === undefined) continue;
    const f = intensityFactor(v);
    const lib = getPose(part, poses[part]);
    if (f >= 1 || !lib || lib.cycle || poses[part] === DEFAULT_POSE[part]) continue;
    const blended = blendJoints(rest, target, f);
    out ??= { ...target };
    for (const j of PART_JOINTS[part]) out[j] = blended[j];
  }
  return out ? guardArms(out, target) : target;
}

/**
 * A trunk asked to move a little (docs/gen-bench.md "Part timing"): a third of the script's spine directions qualify the
 * move ("lean slightly toward the road", "round the back a little", "rise partway") and the library pose played it in
 * full (lean_forward 24 deg, hunch 53), one reason our trunks move twice the real amplitude. Such a beat plays
 * TRUNK_SMALL of the pose's displacement from rest; a beat that holds the same pose (inactive, or "stay" / "keep" /
 * "still") keeps the size it had. Rest and cyclic poses are played as they are. Opt-in, HUMANOID_TRUNK_SIZE=1 (read at
 * call time): the blind pairwise preferred the full poses (natural 8 / 16 / 16 on the tuning set) and one clip gained an
 * arm through the torso.
 */
export const TRUNK_SMALL = 0.6;
export const TRUNK_SMALL_RE = /\b(slight(ly)?|a little|a bit|a touch|lightly|gently|subtl[ey]|halfway|partway|faintly|barely)\b/i;
const TRUNK_HOLD_RE = /\b(hold|holds|stay|stays|keep|keeps|still|remain|remains)\b/i;
export const trunkSizeOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_TRUNK_SIZE === '1';
export function trunkSizeFactor(text: string, inactive: boolean, pose: string, prev?: { pose: string; f: number }): number {
  if (TRUNK_SMALL_RE.test(text)) return TRUNK_SMALL;
  if (prev && prev.pose === pose && (inactive || TRUNK_HOLD_RE.test(text) || !text.trim())) return prev.f;
  return 1;
}
/** One part's joints at fraction f of the way from rest to the pose (static, non-rest poses only; arms guarded). */
function scalePart(target: JointPose, rest: JointPose, poses: Record<BodyPart, string>, part: BodyPart, f: number): JointPose {
  const lib = getPose(part, poses[part]);
  if (f >= 1 || !lib || lib.cycle || poses[part] === DEFAULT_POSE[part]) return target;
  const blended = blendJoints(rest, target, f);
  const out = { ...target };
  for (const j of PART_JOINTS[part]) out[j] = blended[j];
  return guardArms(out, target);
}

/**
 * Joints after a returnToRest beat: each upper-body part (RETURN_PARTS) whose pose is not its rest pose goes back to
 * rest, unless the next beat keeps the same pose (it continues the gesture). Legs never move. Undefined = no change.
 */
export function returnState(landed: { joints: JointPose }, eff: Record<BodyPart, string>, next?: Record<BodyPart, string>, restJ?: JointPose): JointPose | undefined {
  const rest = restJ ?? composePose(DEFAULT_POSE).joints;
  let out: JointPose | undefined;
  for (const part of RETURN_PARTS) {
    if (eff[part] === DEFAULT_POSE[part] || (next && next[part] === eff[part])) continue;
    out ??= { ...landed.joints };
    for (const j of PART_JOINTS[part]) out[j] = [...rest[j]] as typeof rest[typeof j];
  }
  return out;
}

function rootOf(s: State): RootTransform {
  // Ground: lowest contact (heel/toe/knee/seat) rests on the floor, then add airborne lift.
  const y = s.y ?? groundOffset(s.joints, { x: 0, y: 0, z: 0, yaw: 0 }) + s.lift;
  return { x: r3(s.base.x), y: r3(y), z: r3(s.base.z), yaw: r3(s.base.yaw) };
}

/** Largest world-space joint travel (m) between two states (grounded, root move included). */
function maxDisplacement(a: State, b: State): number {
  const wa = fk(a.joints, rootOf(a));
  const wb = fk(b.joints, rootOf(b));
  let m = 0;
  for (const j of JOINTS) m = Math.max(m, Math.hypot(wa[j][0] - wb[j][0], wa[j][1] - wb[j][1], wa[j][2] - wb[j][2]));
  return m;
}

/** FNV-1a 32-bit hex. */
export function hashString(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** A first beat rising out of a droop starts in it (compile.ts; docs/gen-bench.md "Smooth clearance"): HUMANOID_START_FROM=0 restores the rest start. */
export const startFromOn = (): boolean => process.env.HUMANOID_START_FROM !== '0';
const FROM_DROOP_HEAD_RE = /\b(?:from|out of) (?:a |the |its |his |her )?(?:droop\w*|chest|slump\w*|bowed|hung|dropped)\b|\b(?:lift|rais|bring)\w* (?:the )?(?:head|chin) up from\b/i;
const FROM_DROOP_SPINE_RE = /\b(?:uncurl\w*|straighten\w*|unfold\w*|rise|rising|come up|comes up) (?:\w+ ){0,2}(?:from|out of) (?:a |the )?(?:\w+ )?(?:slump\w*|hunch\w*|curl\w*|droop\w*|stoop\w*)\b/i;
/** The droop / slump a first beat says it rises from, on the start pose; undefined when it says none (or is decided as one already). */
export function startFromPose(start: JointPose, head: string, spine: string, headPose: string, spinePose: string): JointPose | undefined {
  const h = FROM_DROOP_HEAD_RE.test(head) && (headPose === 'neutral' || headPose.startsWith('look_up') || headPose === 'tilt_left' || headPose === 'tilt_right');
  const sp = FROM_DROOP_SPINE_RE.test(spine) && (spinePose === 'upright' || spinePose === 'lean_back' || spinePose === 'proud_chest');
  if (!h && !sp) return undefined;
  const out = { ...start };
  const add = (j: JointName, v: [number, number, number]) => { out[j] = clampEuler(j, [start[j][0] + v[0], start[j][1] + v[1], start[j][2] + v[2]]); };
  if (h || sp) { add('neck', [14, 0, 0]); add('head', [22, 0, 0]); }
  if (sp) { add('spine', [5, 0, 0]); add('chest', [20, 0, 0]); }
  return out;
}

export function restState(): State {
  return { joints: composePose(DEFAULT_POSE).joints, base: { x: 0, z: 0, yaw: 0 }, lift: 0, legs: DEFAULT_POSE.legs };
}

export interface CompileResult { clip: CompiledClip; warnings: string[] }

export interface CompileOptions {
  /**
   * Internal (the arm speed budget's second pass, docs/gen-bench.md "Arm paths"): per beat index, a factor on the
   * plain move's time, measured on the first pass's clip (lag, via-keys and turns included).
   */
  armStretch?: Record<number, number>;
  /**
   * Internal (the played-speed guard's second pass, docs/gen-bench.md "Played speed"): per beat index, a factor on the
   * move's time (a gait's upper-body blend; a physical jump's arm path), measured on the first pass's clip as it plays.
   */
  playStretch?: Record<number, number>;
  /** Internal: the played-speed guard's passes so far. */
  playRound?: number;
  /** Overlapping-action strength (see OVERLAP_LAG in sample.ts); 0 = all joints move in lockstep. */
  overlap?: number;
  /** Idle-layer strength (see IDLE_STRENGTH in idle.ts); 0 = no idle motion (sampling is the plain key interpolation). */
  idle?: number;
  /**
   * Part that drives the overlap chain (sample.ts overlapChain). Default: the `lead` of the clip's main beat (largest
   * joint travel among beats that set one), else hips.
   */
  overlapDriver?: LeadPart;
  /** Ignore the decision's personality profile (A/B and tests). Default false. */
  noPersonality?: boolean;
  /** Ignore the decision's liveliness profile and per-beat gaze/weight (A/B and tests). Default false. */
  noLively?: boolean;
  /** Ignore every beat's real-motion segment (the pose path only; A/B and the 'Real motion' toggle). Default false. */
  noSegments?: boolean;
  /**
   * Ignore the decision's layered timeline (docs/timeline.md) and compile its derived beats with the beat compiler
   * (A/B). Default false: a decision with `timeline` compiles per-track layers (timeline/compile.ts).
   */
  noTimeline?: boolean;
  /** Time (ms) of the lead-in rest key (default LEAD_IN_MS + the lively pre-roll). Used by the timeline's base layer. */
  leadInMs?: number;
  /** Compile dancing beats with acting timing instead of on the beat grid (A/B; docs/dance.md). Default false. */
  noDance?: boolean;
  /** Secondary-motion setting for this compile (overrides decision.secondary; docs/secondary.md). */
  secondary?: SecondaryDecision;
  /** No secondary-motion layer (A/B): the clip compiles exactly as before the layer. Default false. */
  noSecondary?: boolean;
  /**
   * Joint-angle coupling for this compile (docs/coupling.md; overrides the env and decision.coupling). null = off.
   */
  coupling?: CouplingRequest | null;
  /**
   * Pose-move easing (docs/motionlib.md "Measured easing"): 'measured' = the per-class easing fitted on real moves
   * (ease.ts) for plain moves whose class is known from the poses; 'generic' (default) = BEAT_EASING_TO_KEY.
   */
  ease?: EaseMode;
  /**
   * 100STYLE style-conditioned gait and idle (docs/gait-style.md): options, or false = off. Absent = the decision's
   * `gaitStyle` (absent there too = STYLE100_DEFAULT: idle only, prompt words).
   */
  style100?: Style100Options | false;
  /** Internal: already-resolved style100 parameters (the timeline's base layer compiles a synthetic decision). */
  style100Params?: Style100Params;
  /** Walk arm swing, elbow bend and chest counter-rotation multipliers (docs/gait-style.md "Arm swing"); absent = 1. */
  walkArms?: WalkArms;
  /** Phrase overlap share for this compile (docs/transitions.md; overrides PHRASE.overlap). 0 = sequential. */
  phraseOverlap?: number;
  /** Beat overlap for this compile (BEAT_OVERLAP; overrides HUMANOID_BEAT_OVERLAP). 0 = the beats in sequence. */
  beatOverlap?: number;
  /** Beats (by index) whose start the beat overlap leaves alone: their join played too fast and asked for more time. */
  beatOverlapSkip?: number[];
  /** Beat keys C1 and the per-joint anticipation / overshoot (PLATEAU; overrides HUMANOID_PLATEAU). */
  plateau?: boolean;
  /** Moving holds (MOVING_HOLD; overrides HUMANOID_MOVING_HOLD). */
  movingHold?: boolean;
}

/** The style100 parameters a compile uses (undefined = off). */
export function style100Of(decision: SequenceDecision, opts: CompileOptions): Style100Params | undefined {
  if (opts.style100Params) return opts.style100Params;
  const o = opts.style100 ?? decision.gaitStyle ?? STYLE100_DEFAULT;
  return o ? resolveStyle100(decision, o) : undefined;
}
/** style100 on: the idle layer keeps the seed of the same decision compiled without it (paired A/B, like coupling). */
export function offStyleIdleSeed(decision: SequenceDecision, opts: CompileOptions): number | undefined {
  return (compileClipDetailed(decision, { ...opts, style100: false, style100Params: undefined }).clip as LaggedClip).idle?.seed;
}

/**
 * A tempo's step time (ms) and length (m) with the style100 ratios on top. With speedCap the styled speed stays at or
 * below the larger of the unstyled speed and the snappy tempo's: the step-length ratio shrinks and the step-time ratio
 * grows by the same factor.
 */
export function styledGait(stepMs: number, strideM: number, p?: Style100Params): [number, number] {
  if (!p) return [stepMs, strideM];
  let t = p.stepTime, s = p.stride;
  if (p.speedCap) {
    const cap = Math.max(strideM / stepMs, GAIT_STRIDE_M.snappy / GAIT_STEP_MS.snappy);
    const v = (strideM * s) / (stepMs * t);
    if (v > cap) { const f = Math.sqrt(cap / v); s *= f; t /= f; }
  }
  return [stepMs * t, strideM * s];
}

/** The idle-layer fields style100 sets (period, standing posture). */
export function idleStyleOf(p: Style100Params): { period?: number; posture?: [number, number]; postureFill?: boolean } {
  if (!p.layers.idle) return {};
  const posture = p.layers.posture && (p.idleLeanDeg || p.idleHeadDeg);
  return { ...(p.period !== 1 ? { period: p.period } : {}), ...(posture ? { posture: [p.idleLeanDeg, p.idleHeadDeg] as [number, number], ...(p.postureFill ? { postureFill: true } : {}) } : {}) };
}

/** After a dance run that ends the clip, the last key is held only this long (the ending already settles). */
export const DANCE_FINAL_MS = 120;
/** Real-motion style window fade around a dance run (the layers hand over to the raw grid keys). */
export const DANCE_FADE_MS = 150;

/** Final settle is extended by this much when the personality has idle mannerisms (an idle tail they can play in). */
export const PERSONALITY_TAIL_MS = 500;
/**
 * Opt-in (env HUMANOID_TAIL_TRIM=1, read at compile time; docs/gen-bench.md "Gap analysis"): the personality's idle
 * tail only where a mannerism plays in it. 168 of 300 tuning-set clips ended on a 900 ms hold (the 400 ms settle + this
 * tail), 226 of them standing back at rest, and a mannerism played in the tail in 46; trimmed, the clip ends
 * FINAL_SETTLE_MS after its last arrival (or once the overlap lag has landed). Realism +0.004, but the blind pairwise
 * preferred the longer ending on natural (1 / 4 / 11), so the tail stays by default.
 */
export const tailTrimOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_TAIL_TRIM === '1';
/** Anticipation amount per script anticipation level on the personality path (x StyleParams.anticipation). */
export const PERSONALITY_ANTICIPATION: Record<string, number> = { none: 0, small: 0.05, big: 0.1 };

/**
 * Arm speed budget (docs/gen-bench.md "Arm paths"): on a generic clip a plain move into a pose takes at least the
 * time that keeps its hands' peak speed (the bell of the path they play) under `peak` m/s; real fast arm moves peak at
 * 4-6 m/s. HUMANOID_ARM_SPEED=0 (read at call time) restores the tempo's time alone.
 */
export const ARM_SPEED = { peak: 4.6, slack: 1.04, maxStretch: 1.6 };
/**
 * The arm budget's window ends where the next beat starts moving (docs/gen-bench.md "Lying down"). Opt-in
 * (HUMANOID_ARM_WINDOW=1): on the new-set sweep it changed 13 clips, shortened them 2-8% and lowered the realism
 * estimate on the moves it sped up (surprised_run 0.39 -> 0.30), one new smoothness fail.
 */
export const armWindowOn = (): boolean => process.env.HUMANOID_ARM_WINDOW === '1';
export const armSpeedOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_ARM_SPEED !== '0';
/**
 * Played-speed guard (docs/gen-bench.md "Played speed"): the arm budget above times plain moves and hops off their keys
 * alone (plain moves and hops; hands only). On a generic clip the compiled clip's keys are also sampled as they play
 * (60 Hz, with the overlap lag, every joint, every kind of move); a beat whose move still takes a joint past `trigger` m/s over a 33 ms step, or
 * past `accel` m/s^2, gets its move time stretched by speed / `target` (or the square root of the acceleration's
 * ratio), at most `maxStretch` in all, on up to `rounds` more passes. Where a joint is past `screen` m/s on the keys,
 * the lively layer is sampled too. A stretched clip is kept only if it stays under `maxMs` (the judge's clip-length
 * limit, LIMITS.maxTotalMs) and has no more out-of-range in-betweens. HUMANOID_PLAY_SPEED=0 (read at call time)
 * restores the clip as is.
 */
export const PLAY_SPEED = { maxMs: 15000, screen: 3.6, trigger: 4.8, target: 4.5, accel: 140, accelTarget: 125, maxStretch: 2, rounds: 2, settleMs: 300 };
export const playSpeedOn = (): boolean => process.env.HUMANOID_PLAY_SPEED !== '0';
/** A generic clip's spin brings the arms in under SPIN_ARM_PEAK (spin.ts SpinInput.armPeak); off with HUMANOID_SPIN_ARMS=0. */
export const spinArmsOn = (): boolean => process.env.HUMANOID_SPIN_ARMS !== '0';
export const SPIN_ARM_PEAK = 3.5;
/** The arm budget check's stretch lengthens a generic hop's flight (docs/gen-bench.md "Smooth clearance"); off with HUMANOID_HOP_FLIGHT=0. */
export const hopFlightOn = (): boolean => process.env.HUMANOID_HOP_FLIGHT !== '0';
/** The arm speed budget on generic hops (docs/gen-bench.md "Arm paths"); off with HUMANOID_HOP_ARMS=0. */
export const hopArmsOn = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_HOP_ARMS !== '0';

/**
 * The other pose of a decision dance phase with one pose (docs/gen-bench.md "Dance holds"): the dance run alternates A
 * and this on every count, so the counts after the first carry the move instead of freezing it (the upper body
 * stood still in 88-100 % of a run's 10 Hz frames). The upper
 * body mirrored (a sway / an arm out to the other side) when that keeps the hands within DANCE_CARRY_MIRROR_M of A;
 * else (a symmetric pose, or one whose mirror swaps a raised arm) the arms pump DANCE_CARRY_PULSE of the way back
 * toward rest. The legs stay A's (the footwork carries them).
 */
export const DANCE_CARRY_MIRROR_M = 0.6, DANCE_CARRY_PULSE = 0.3;
export function danceCarry(A: JointPose, rest: JointPose): JointPose {
  const upper = Object.fromEntries(UPPER_JOINTS.map((j) => [j, A[j]])) as Partial<JointPose>;
  const mir = { ...A, ...mirrorJoints(upper) } as JointPose;
  const wa = fk(A, ZERO_ROOT), wm = fk(mir, ZERO_ROOT);
  const travel = Math.max(...(['l_wrist', 'r_wrist'] as const).map((j) => Math.hypot(wa[j][0] - wm[j][0], wa[j][1] - wm[j][1], wa[j][2] - wm[j][2])));
  if (travel >= 0.12 && travel <= DANCE_CARRY_MIRROR_M) return projectFeasible(mir);
  const arms = [...PART_JOINTS.left_arm, ...PART_JOINTS.right_arm];
  const pulse = blendJoints(A, rest, DANCE_CARRY_PULSE);
  return projectFeasible({ ...A, ...Object.fromEntries(arms.map((j) => [j, pulse[j]])) } as JointPose);
}

/** Transition time (ms) into a beat's pose that moves some joint by up to `dispM` meters. */
export function transitionMs(tempo: string, dispM: number, opts: { airborne?: boolean; step?: boolean } = {}): number {
  if (opts.airborne) return Math.max(AIR_TEMPO_MS[tempo] ?? AIR_TEMPO_MS.normal, Math.round((dispM * 1000) / AIR_MAX_AVG_SPEED));
  const fitts = opts.step ? STEP_MS[tempo] ?? STEP_MS.normal : (TEMPO_MS[tempo] ?? TEMPO_MS.normal) + (TEMPO_MS_PER_M[tempo] ?? TEMPO_MS_PER_M.normal) * dispM;
  return Math.round(Math.max(fitts, (dispM * 1000) / MAX_AVG_SPEED));
}

/** Hold time (ms) after a beat's pose lands. */
export function holdMs(hold: string, tempo: string): number {
  return Math.round((HOLD_MS[hold] ?? 0) * (HOLD_TEMPO[tempo] ?? 1));
}

let envCompileRaw: string | undefined;
let envCompile: CompileOptions = {};
/**
 * Eval-only compile knobs (docs/pipeline.md sweep): Node env HUMANOID_COMPILE = JSON of CompileOptions fields (overlap,
 * idle, noLively, secondary, ...), merged under the call's own options. Absent (always in the app) = no change.
 */
export function envCompileOptions(): CompileOptions {
  const raw = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_COMPILE;
  if (raw !== envCompileRaw) {
    envCompileRaw = raw;
    try { envCompile = raw ? (JSON.parse(raw) as CompileOptions) : {}; } catch { envCompile = {}; }
  }
  return envCompile;
}

/** A timeline decision whose prompt an outdoor prop's staging claims (outdoor.ts): compiled on its beats instead. */
function outdoorTakesTimeline(d: SequenceDecision): boolean {
  if (!d.plan || !d.beats?.length) return false;
  const r = handToolRunOf(d);
  return !!r && isOutdoorKind(r.spec.kind);
}

/**
 * The whole-clip staged runs (swim .. react) and the robot run before them, in compile's precedence order: a module
 * claims only when none before it did. compileClipDetailed takes its runs from here, and stagedClaimOf asks the same
 * function, so the staged fast path (staged-claim.ts) can never disagree with the compile.
 */
export function wholeClipRuns(decision: SequenceDecision) {
    const robotRun = ROBOT_STAGING.on ? robotRunOf(decision) : undefined;
    const swimRun = robotRun ? undefined : swimRunOf(decision);
    const flowRun = robotRun || swimRun ? undefined : flowRunOf(decision);
    const mlbRun = robotRun || swimRun || flowRun ? undefined : mlbRunOf(decision);
    const jyRun = robotRun || swimRun || flowRun || mlbRun ? undefined : jyRunOf(decision);
    const fwRun: FwRun | FlwRun | undefined = robotRun || swimRun || flowRun || mlbRun || jyRun ? undefined : fwRunOf(decision) ?? flwRunOf(decision);
    const hopRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun ? undefined : hopRunOf(decision);
    const fbRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || hopRun ? undefined : fishBowRunOf(decision);
    const swingRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || hopRun ? undefined : swingRunOf(decision);
    const doorRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || hopRun || swingRun ? undefined : doorRunOf(decision);
    const ballRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || hopRun ? undefined : ballRunOf(decision);
    const greetRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || hopRun || ballRun ? undefined : greetRunOf(decision);
    const gymRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || hopRun || ballRun || greetRun ? undefined : gymRunOf(decision);
    const tableRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || hopRun || ballRun || greetRun || gymRun ? undefined : tableRunOf(decision);
    const choreRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || hopRun || ballRun || greetRun || gymRun || tableRun ? undefined : choreRunOf(decision);
    const marchRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || hopRun || ballRun || greetRun || gymRun || tableRun || choreRun ? undefined : marchRunOf(decision);
    const prayRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || hopRun || ballRun || greetRun || gymRun || tableRun || choreRun || marchRun ? undefined : prayRunOf(decision);
    const phoneRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || hopRun || ballRun || greetRun || gymRun || tableRun || choreRun || marchRun || prayRun ? undefined : phoneRunOf(decision);
    const handRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || hopRun || ballRun || greetRun || gymRun || tableRun || choreRun || marchRun || prayRun || phoneRun ? undefined : handToolRunOf(decision);
    const boardRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || hopRun || ballRun || greetRun || gymRun || tableRun || choreRun || marchRun || prayRun || phoneRun || handRun ? undefined : boardRunOf(decision) ?? rideRunOf(decision) ?? mountRunOf(decision);
    const reactRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || hopRun || ballRun || greetRun || gymRun || tableRun || choreRun || marchRun || prayRun || phoneRun || handRun || boardRun ? undefined : reactRunOf(decision);
  return { robotRun, swimRun, flowRun, mlbRun, jyRun, fwRun, hopRun, fbRun, swingRun, doorRun, ballRun, greetRun, gymRun, tableRun, choreRun, marchRun, prayRun, phoneRun, handRun, boardRun, reactRun };
}

/** A whole-clip staged module's claim on a decision: the module (as the clip records it), its kind, the beats. */
export interface StagedClaim { module: string; kind?: string; beats: number[] }

/**
 * Which whole-clip staged module (wholeClipRuns, after the same decision passes compileClipDetailed applies first)
 * stages this decision, if one does and its run takes every beat; undefined otherwise (the robot run, a timeline
 * decision, no claim). The staged fast path (staged-claim.ts) asks this on the rules decision it then compiles.
 */
export function stagedClaimOf(decision0: SequenceDecision): StagedClaim | undefined {
  const decision = carryRootDecision(uprightShrugDecision(coherentAimDecision(decision0)));
  if (decision.timeline && !outdoorTakesTimeline(decision)) return undefined;
  const W = wholeClipRuns(decision);
  if (W.robotRun) return undefined;
  const runs: [string, { beats: readonly { beatIndex: number }[]; spec?: unknown } | undefined][] = [
    ['swim', W.swimRun], ['flow', W.flowRun], ['mlb', W.mlbRun], ['jugyoga', W.jyRun],
    [W.fwRun && fwRunOf(decision) ? 'fencebowl' : 'floorwall', W.fwRun], ['hop', W.hopRun], ['fishbow', W.fbRun],
    ['swing', W.swingRun], ['door', W.doorRun], ['ball', W.ballRun], ['greet', W.greetRun], ['gym', W.gymRun],
    ['table', W.tableRun], ['chore', W.choreRun], ['march', W.marchRun], ['pray', W.prayRun], ['phone', W.phoneRun],
    ['handtool', W.handRun], [W.boardRun && boardRunOf(decision) ? 'board' : W.boardRun && rideRunOf(decision) ? 'ride' : 'mount', W.boardRun], ['react', W.reactRun],
  ];
  const hit = runs.find(([, r]) => r);
  if (!hit) return undefined;
  const [module, run] = hit;
  const beats = run!.beats.map((b) => b.beatIndex);
  if (decision.beats.some((b) => !beats.includes(b.beatIndex))) return undefined; // not the whole clip
  const spec = run!.spec as { kind?: unknown; sport?: unknown } | undefined;
  const kind = typeof spec?.kind === 'string' ? spec.kind : typeof spec?.sport === 'string' ? spec.sport : undefined;
  return { module, ...(kind ? { kind } : {}), beats };
}

export function compileClipDetailed(decision: SequenceDecision, opts0: CompileOptions = {}): CompileResult {
  const decisionIn = decision;
  const opts: CompileOptions = { ...envCompileOptions(), ...opts0 };
  // side / back points follow the head and torso turn (aim.ts, docs/point.md); the decision itself otherwise
  decision = coherentAimDecision(decision);
  // a shrug lifts the shoulders over an upright trunk, not a slump (shrug.ts, docs/shrug.md)
  decision = uprightShrugDecision(decision);
  // a carry's roots follow its words (carry.ts): "carries it across the room" walks, a put-down stays
  decision = carryRootDecision(decision);
  // a walk's / run's "swing the arms with the steps" picks (swing_forward / swing_back) are the gait's own counter-swing,
  // not one arm held out front for the whole walk (walkArmsDecision)
  decision = walkArmsDecision(decision);
  // a moving gesture the arm's words do not ask for is the decision model's own pick again (wordedGestureDecision)
  decision = wordedGestureDecision(decision);
  // layered per-part timeline (docs/timeline.md): absent on beat decisions, so this path never runs for them
  // (an outdoor prop's staging, outdoor.ts, docs/outdoor.md, is the whole clip: "text while walking" asks for two
  // actions at once and gets a timeline decision, but the staging walks and texts; its beats carry the run)
  if (decision.timeline && !opts.noTimeline && !outdoorTakesTimeline(decision)) return compileTimelineDetailed(decision, opts);
  const warnings: string[] = [];
  /** Beats whose move the played-speed guard can stretch (PLAY_SPEED: a plain move / hop / jump / step / level change, a gait). */
  const stretchable = new Set<number>();
  const transitions: number[] = [];
  /** Plain moves under the arm speed budget: beat, move start, settle end (ms). */
  const armMoves: { b: number; t0: number; t1: number; peak?: number }[] = [];
  const leads: { lead: LeadPart; disp: number }[] = [];
  const keys: CompiledPoseKey[] = [];
  let t = 0;

  const push = (tMs: number, s: State, beatIndex: number, kind: PoseKey['kind'], easingIn: string | null, role?: CompiledPoseKey['role']) => {
    const prev = keys[keys.length - 1];
    if (prev && easingIn) prev.easing = easingIn;
    const tt = Math.round(tMs);
    if (prev && tt <= prev.tMs) return; // never emit non-increasing keys
    const k: CompiledPoseKey = { tMs: tt, beatIndex, joints: s.joints, root: rootOf(s), easing: 'linear', kind };
    if (s.lift) k.lift = r3(s.lift);
    if (role) k.role = role;
    keys.push(k);
    t = tt;
  };

  // personality (absent profile = none of this runs: output identical to before)
  const style: StyleParams | undefined = decision.personality && !opts.noPersonality ? resolveStyle(decision.personality, decision.prompt) : undefined;
  const libRest = composePose(DEFAULT_POSE).joints;
  // a generic clip (lively, no whole-clip staged module): the arm speed budget, the feasible style / variation below
  const W = wholeClipRuns(decision);
  const genericClip = !!decision.lively && !opts.noLively && !Object.values(W).some(Boolean);
  const inRange = genericClip && armRangeOn();
  const styleJ = (j: JointPose, poses: Record<BodyPart, string>, hand?: string) =>
    style && L.pose ? keepInRange(guardArms(stylePose(j, style, { poses, rest: libRest, dominant: dominantOf(hand) }), j), j, inRange) : j;
  const restJ = styleJ(libRest, DEFAULT_POSE);

  const timings: BeatTiming[] = [];
  /** The trunk's size on the previous beat (TRUNK_SMALL): a held trunk keeps it. */
  let trunkPrev: { pose: string; f: number } | undefined;
  /** Phrase overlaps to compose (docs/transitions.md): return start, return end (popped), the base key at the next move's start. */
  const phraseJoins: PhraseJoin[] = [];
  /** Beat overlaps to compose (BEAT_OVERLAP): the arrival's start key, its (removed) pose key, the next move's base start key. */
  const beatJoins: BeatJoin[] = [];
  let overlapped = 0, perDof = 0;
  /** Hold keys that drift (MOVING_HOLD): the beat overlap takes them as holds. */
  const movingHolds = new Set<CompiledPoseKey>();
  const secondaryLag = new Set<'l' | 'r'>();
  // liveliness (absent profile = none of this runs: output identical to before)
  const lively = decision.lively && !opts.noLively ? decision.lively : undefined;
  // a character the user asked for keeps the personality's own wave (its size variant carries the persona)
  const waveP = lively && !(style && decision.plan.userPersonality) ? clipWavePoses(lively) : undefined;
  const jit = lively ? livelyRng(lively.seed, 6) : undefined;
  const vary = lively ? livelyRng(lively.seed, 9) : undefined;
  // per run: one tempo for every move (+-12%) and a short pre-roll before the first move (the actor settles)
  const runTempo = lively ? 1 + RUN_TEMPO_JITTER * (2 * livelyRng(lively.seed, 10)() - 1) : 1;
  const preRoll = lively ? Math.round(PRE_ROLL_MS * livelyRng(lively.seed, 11)()) : 0;
  const lvBeats: LivelyBeatInfo[] = [];
  /** Real-motion windows (docs/motionlib.md): where sampling plays the keys raw for the segment's joints. */
  const realWindows: RealWindow[] = [];
  /** Spin windows (key index range, pivot foot, turn times): the pivot toe is held under the lively stance after it. */
  const spinRecs: SpinRec[] = [];
  /** Stepping turns' pivots (absolute ms): the visible pivot toe is held after the lively stance. */
  const turnRecs: TurnRec[] = [];
  const danceGrids: DanceGrid[] = [];
  /** Secondary layer (docs/secondary.md): dance windows and accent times (ms, strength). */
  const danceWindows: [number, number][] = [];
  const accents: [number, number][] = [];
  /** Arms that follow a cycle's path (an overhead circle): [side, t0, t1] ms, for the secondary layer. */
  const cycleLimbs: ['l' | 'r', number, number][] = [];

  let cur = restState();
  if (style) cur = { ...cur, joints: restJ };
  // a first beat that rises out of a droop / slump starts in it (a generic clip, docs/gen-bench.md "Smooth clearance";
  // HUMANOID_START_FROM=0 restores the rest start): stretch_wake's "stirs awake and lifts the head" ("raise the chin from
  // a droop", "uncurl from a soft slump") was decided as the rest pose it already stood in, a dead beat the foot lock's
  // setting-down of the feet had hidden (the knees moved 5 cm, the head 0.6 cm)
  if (genericClip && startFromOn()) {
    const b0 = [...decision.beats].sort((x, y) => x.beatIndex - y.beatIndex)[0];
    const sb0 = b0 ? decision.plan.script?.beats[b0.beatIndex] : undefined;
    if (b0 && sb0) {
      const from = startFromPose(cur.joints, `${sb0.body?.head ?? ''}`, `${sb0.body?.spine ?? ''}`, b0.poses.head, b0.poses.spine);
      if (from) cur = { ...cur, joints: from };
    }
  }
  push(0, cur, -1, 'rest', null);
  const beats = [...decision.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  // dance mode (docs/dance.md): runs of dancing beats compile on a beat grid (absent = acting timing, as before)
  // spins (spin.ts, docs/spin.md): the spin beat turns the whole amount on one foot, the chain's other beats stay
  const spinInfo = SPIN_STAGING.on ? spinBeatsOf(decision) : new Map<number, never>();
  const spinCard = planAnchor(decision.plan)?.card;
  // a turn card (a pirouette) is staged as acting beats: the dance grid keeps the root still and never turned
  const spinNoDance = !!spinCard && [...spinInfo.values()].some((s) => s.role === 'spin') && namesSpin([spinCard.id, spinCard.name, ...(spinCard.aliases ?? [])].join(' ; '));
  // the robot (robot.ts, docs/robot.md): the run of robot beats plays a staccato robot routine (or a robot march)
  // instead of the dance grid / acting beats
  /** Arm speed budget on: a generic clip (lively, no whole-clip staged module). */
  const genericArms = genericClip;
  /** Range-safe in-betweens (hop apex, step mid, level-change vias) on a generic clip. */
  const safeMid = genericArms && midRangeOn();
  const armBudget = armSpeedOn() && genericArms;
  /** A generic clip's planted moves (kneel, floor reach, sneak crouch) take the arms on the anatomical path (PLANTED_ARMS). */
  const plantedArms = genericArms && plantedArmsOn() ? { armPath: true } : {};
  const robotRun = W.robotRun;
  const robotBeats = new Set(robotRun?.beats ?? []);
  // playing an instrument (instrument.ts, docs/instrument.md): the run of playing beats is staged per frame on the
  // instrument (the guitar / violin / trumpet held on the body, the drums / piano seated at a kit / a keyboard); it
  // takes the place of a chair run ("sit at the piano and play"); never on a card
  // swimming (swim.ts, docs/swim.md): the whole clip is staged per frame in a pool (horizontal at the surface, the
  // stroke's arm cycle, kick, roll and breaths; upright treading water); it takes the place of every other staging,
  // a move card's too (a card can't put the body in the water)
  const swimRun = W.swimRun;
  const swimBeats = new Set(swimRun?.beats.map((b) => b.beatIndex) ?? []);
  const swims: ClipSwim[] = [];
  // the moonwalk, tai chi, a runner's stretches (flow.ts, docs/flow.md): the whole clip is staged per frame (the
  // backward glide on a flat sliding foot and a toe foot, heels popping over; the commencement, cloud hands, a
  // brush-knee step and the closing on C1 splines; quad stretches with the hand on the ankle, a lunge into a half split,
  // arm-across shoulder stretches); a move card's too (the moonwalk card)
  const flowRun = W.flowRun;
  const flowBeats = new Set(flowRun?.beats.map((b) => b.beatIndex) ?? []);
  const flows: ClipFlow[] = [];
  // the macarena, tying the shoes, looking through binoculars (mlb.ts, docs/mlb.md): the whole clip is staged per
  // frame (the 16-count arm sequence with the hands on the body, the hip swirl and the quarter-turn jump; a half-kneel
  // with both hands working the laces through a knot, loops and a double knot; binoculars raised from the chest to the
  // eyes, a slow scan, a focus twitch, a point); a move card's too (the macarena card); before floorreach.ts's shoe reach
  const mlbRun = W.mlbRun;
  const mlbBeats = new Set(mlbRun?.beats.map((b) => b.beatIndex) ?? []);
  const mlbs: ClipMlb[] = [];
  const mlbHeld: ClipHeld[] = [];
  // juggling, yoga balance poses, putting on / taking off a jacket (jugyoga.ts, docs/jugyoga.md): the whole clip is
  // staged per frame (a 3-ball cascade with the balls on real paths; the tree pose's foot on the inner thigh, warrior
  // II's wide stance and bent front knee; a jacket threaded on sleeve by sleeve); before hop.ts ("stand on one leg yoga")
  const jyRun = W.jyRun;
  const jyBeats = new Set(jyRun?.beats.map((b) => b.beatIndex) ?? []);
  const jys: ClipJy[] = [];
  const jyHeld: ClipHeld[] = [];
  // fencing, bowling, climbing a rope (fencebowl.ts, docs/fencebowl.md): the whole clip is staged per frame (en garde,
  // advances, a lunge and its recovery, a retreat, a parry and a riposte with a foil in the hand; a 4-step bowling
  // approach with the pendulum swing, the slide and a low release, the ball rolling into the pins; a J-hook rope climb
  // hand over hand and back down)
  // crawling, rock climbing, the breakdance windmill (floorwall.ts, docs/floorwall.md): the whole clip is staged per
  // frame on the same run (a contralateral crawl on the hands and knees / the belly under a bar or laser beams; a
  // climbing wall's holds one limb at a time, the top and the drop to the pad; toprock, windmills on the upper back
  // with the legs in a V, a baby freeze)
  const fwRun: FwRun | FlwRun | undefined = W.fwRun;
  const fwBeats = new Set(fwRun?.beats.map((b) => b.beatIndex) ?? []);
  const fws: ClipFw[] = [];
  const flws: ClipFlw[] = [];
  const fwHeld: ClipHeld[] = [];
  // one-foot hops, skipping, hopscotch, balancing on one leg (hop.ts, docs/hop.md): the whole clip is staged per frame
  // (foot contacts and ballistic flights; the free leg tucked / the knee driven up; the arms counterbalancing); a move
  // card's too
  const hopRun = W.hopRun;
  const hopBeats = new Set(hopRun?.beats.map((b) => b.beatIndex) ?? []);
  const hops: ClipHop[] = [];
  // fishing and archery (fishbow.ts, docs/fishbow.md): a spinning rod's cast, wait, bite, hook set and reel-in with the
  // line out to a bobber and a fish; a recurve bow's arrows taken from a quiver, nocked, drawn to the anchor, aimed and
  // loosed at a target; staged for the whole clip with the implement drawn in the hands; a move card's too
  const fbRun = W.fbRun;
  const fbBeats = new Set(fbRun?.beats.map((b) => b.beatIndex) ?? []);
  const fishBows: ClipFishBow[] = [];
  const fbHeld: ClipHeld[] = [];
  // swinging an implement / throwing a disc (swing.ts, docs/swing.md): a baseball bat, a tennis rally / stroke / serve,
  // a golf club, a frisbee backhand, staged for the whole clip with the bat / racket / club / disc in the hands (and the
  // pitched / incoming / tossed / teed ball); a move card's too
  const swingRun = W.swingRun;
  const swingBeats = new Set(swingRun?.beats.map((b) => b.beatIndex) ?? []);
  const swings: ClipSwingStroke[] = [];
  const swingHeld: ClipHeld[] = [];
  // door interactions (door.ts, docs/door.md): opening a door (a push / a pull, a lever / a knob) and walking through,
  // a knock first, closing it behind, a key turned in the lock, staged for the whole clip with the door drawn and its
  // leaf turning; a move card's too
  const doorRun = W.doorRun;
  const doorBeats = new Set(doorRun?.beats.map((b) => b.beatIndex) ?? []);
  const doors: ClipDoor[] = [];
  const doorHeld: ClipHeld[] = [];
  // ball play (ball.ts, docs/ball.md): a catch / dribble / shot / two-hand bounce / kick is staged for the whole clip
  // with the ball on a real path (in the hands, in flight, bouncing, kicked) and a hoop for a shot; a move card's too
  const ballRun = W.ballRun;
  const ballBeats = new Set(ballRun?.beats.map((b) => b.beatIndex) ?? []);
  const balls: ClipBall[] = [];
  const ballHeld: ClipHeld[] = [];
  // greetings with an implied partner (greet.ts, docs/greet.md): a handshake / high five / fist bump / hug is staged for
  // the whole clip, the eyes on the partner's face, the hands on the partner's hand / torso; a move card's too
  const greetRun = W.greetRun;
  // floor exercises and weight lifting (gym.ts, docs/gym.md): push-ups / sit-ups / crunches / a plank / burpees on the
  // floor, curls / a press / a deadlift / a barbell squat / a bench press with the dumbbells / barbell in the hands, staged
  // for the whole clip; a move card's too
  const gymRun = W.gymRun;
  const gymBeats = new Set(gymRun?.beats.map((b) => b.beatIndex) ?? []);
  const gyms: ClipGym[] = [];
  const gymHeld: ClipHeld[] = [];
  // hand tasks at a desk / table / counter (table.ts, docs/table.md): typing / writing / eating seated at a desk or a
  // table, stirring a pot at a stove, drinking from a cup, staged for the whole clip with the props in the hands
  const tableRun = W.tableRun;
  const tableBeats = new Set(tableRun?.beats.map((b) => b.beatIndex) ?? []);
  const tables: ClipTable[] = [];
  const tableHeld: ClipHeld[] = [];
  // household chores (chores.ts, docs/chores.md): washing the dishes at a sink, ironing a shirt on a board, folding a
  // shirt at a counter, watering two potted plants, staged for the whole clip with the furniture and the things in hand
  const choreRun = W.choreRun;
  const choreBeats = new Set(choreRun?.beats.map((b) => b.beatIndex) ?? []);
  const chores: ClipChore[] = [];
  const choreHeld: ClipHeld[] = [];
  // marching / standing to attention (march.ts, docs/marchpray.md): the drill (attention with a stamp, a salute, the
  // paces forward or in place with the arms swinging opposite to the legs, the halt) staged for the whole clip; praying
  // (pray.ts): the palms pressed together at the sternum, the head bowed, standing or down on both knees
  const marchRun = W.marchRun;
  const marchBeats = new Set(marchRun?.beats.map((b) => b.beatIndex) ?? []);
  const marches: ClipMarch[] = [];
  const prayRun = W.prayRun;
  const prayBeats = new Set(prayRun?.beats.map((b) => b.beatIndex) ?? []);
  const prays: ClipPray[] = [];
  // phone calls and selfies (phone.ts, docs/phone.md): the phone out of the pocket, at the ear while talking (the free
  // hand gesturing, the weight shifting, a small turn) or held up high in front for a selfie, staged for the whole clip
  // with the phone drawn in the hand; a move card's too
  const phoneRun = W.phoneRun;
  const phoneBeats = new Set(phoneRun?.beats.map((b) => b.beatIndex) ?? []);
  const phones: ClipPhone[] = [];
  const phoneHeld: ClipHeld[] = [];
  // one-handed tool work (handtool.ts, docs/handtool.md): vacuuming with an upright vacuum (push / pull strokes with a
  // lunge, stepping down the lane, a turn) and hammering a nail at a workbench (the nail pinched, set, driven home),
  // staged for the whole clip with the tool drawn in the hand
  const handRun = W.handRun;
  const handBeats = new Set(handRun?.beats.map((b) => b.beatIndex) ?? []);
  // board sports (board.ts, docs/board.md): riding a skateboard (pushes, a carve, an ollie), skiing (linked turns, pole
  // plants), surfing and snowboarding, staged for the whole clip on a travelling board drawn under the feet
  // (and the rides, ride.ts, docs/ride.md: a bicycle, a kayak / canoe, ice skates, staged the same way: a BoardRun with
  // a ride's sport, its vehicle the board seat; and the mounts, mount.ts, docs/mount.md: a car, a horse, a lasso)
  const boardRun = W.boardRun;
  const boardBeats = new Set(boardRun?.beats.map((b) => b.beatIndex) ?? []);
  const boards: ClipBoard[] = [];
  const boardHeld: ClipHeld[] = [];
  // emotional reactions (react.ts, docs/react.md): a startle (the flinch, a hop back, a hand to the chest, breaths, a
  // nervous look round), a tantrum (alternating fist pounds and foot stamps, head shakes, flailing, a turn away with the
  // arms crossed and huffs), a laugh (the point first, bouncing bouts with the head back and doubled over, a slap on the
  // thigh, a tear wiped), staged for the whole clip
  const reactRun = W.reactRun;
  const reactBeats = new Set(reactRun?.beats.map((b) => b.beatIndex) ?? []);
  const reacts: ClipReact[] = [];
  const handTools: ClipHandTool[] = [];
  const handHeld: ClipHeld[] = [];
  const greetBeats = new Set(greetRun?.beats.map((b) => b.beatIndex) ?? []);
  const greets: ClipGreet[] = [];
  const instRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || hopRun || ballRun || greetRun || gymRun || tableRun || choreRun || marchRun || prayRun || phoneRun || handRun || boardRun || reactRun || instrumentBlockedByCard(decision.plan) ? undefined : instrumentRunOf(decision);
  const instBeats = new Set(instRun?.beats.map((b) => b.beatIndex) ?? []);
  let instOn: boolean | undefined;
  // two-handed tool work (tool.ts, docs/tool.md): the run of working beats is staged per frame with both hands on the
  // tool's shaft (a broom / mop / rake / shovel / paint roller) or seated in a rowboat on the oars; never on a card
  const toolRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || ballRun || greetRun || gymRun || tableRun || choreRun || marchRun || prayRun || phoneRun || handRun || boardRun || reactRun || instRun || toolBlockedByCard(decision.plan) ? undefined : toolRunOf(decision);
  const toolBeats = new Set(toolRun?.beats.map((b) => b.beatIndex) ?? []);
  let toolOn: boolean | undefined;
  /** Held props of the tool run (the tool, the oars, the shovel's load). */
  const toolHeld: ClipHeld[] = [];
  // sitting on a chair (chair.ts, docs/sit.md): the run from the sit-down to the stand-up is staged on an implied seat
  const chairRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || ballRun || greetRun || gymRun || tableRun || choreRun || marchRun || prayRun || phoneRun || handRun || boardRun || reactRun || instRun || toolRun ? undefined : chairRunOf(decision);
  const chairBeats = new Set(chairRun?.beats.map((b) => b.beatIndex) ?? []);
  /** The chair run is staged (decided at its first beat: it needs the character standing on its feet). */
  let chairOn: boolean | undefined;
  /** Seat props of the clip (world), for the renderer. */
  const seats: ClipSeat[] = [];
  /** Carry windows (carry.ts): per staged beat of a carry, its role, span and the moment the hand reaches the load (moveEnd). */
  const carryWins: { role: 'pick' | 'hold' | 'put'; t0: number; t1: number; moveEnd: number; sides: ('l' | 'r')[] }[] = [];
  // falls and getting up (fall.ts, docs/fall.md): the run from the balance loss to the get-up is staged per frame
  // acrobatics (acro.ts, docs/acro.md): the run from the set-up to the landing / hold is staged per frame (inverted on
  // the hands, rolling on the back, a ballistic flip, a split); never on a card
  const acroRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || ballRun || greetRun || gymRun || tableRun || choreRun || marchRun || prayRun || phoneRun || handRun || boardRun || reactRun || chairRun || instRun || toolRun || planAnchor(decision.plan) ? undefined : acroRunOf(decision);
  const acroBeats = new Set(acroRun?.beats.map((b) => b.beatIndex) ?? []);
  let acroOn: boolean | undefined;
  const acros: ClipAcro[] = [];
  const fallRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || ballRun || greetRun || gymRun || tableRun || choreRun || marchRun || prayRun || phoneRun || handRun || boardRun || reactRun || chairRun || instRun || toolRun || acroRun ? undefined : fallRunOf(decision);
  const fallBeats = new Set(fallRun?.beats.map((b) => b.beatIndex) ?? []);
  let fallOn: boolean | undefined;
  const falls: ClipFall[] = [];
  // stairs and ladders (stairs.ts, docs/stairs.md): from the beat that sets off up / down to the clip's end, staged per
  // frame on a staircase / ladder prop (the feet on the treads, the body rising a riser per step); never on a card
  const stairRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || ballRun || greetRun || gymRun || tableRun || choreRun || marchRun || prayRun || phoneRun || handRun || boardRun || reactRun || chairRun || instRun || toolRun || fallRun || acroRun || planAnchor(decision.plan) ? undefined : stairRunOf(decision);
  const stairBeats = new Set(stairRun?.beats.map((b) => b.beatIndex) ?? []);
  let stairOn: boolean | undefined;
  // looking at something held in the hand (handlook.ts, docs/handlook.md): the run of standing beats from the first
  // look is staged per frame (the hand up in front of the eyes, the gaze on it, impatient glances / sigh / foot tap)
  // grooming / self-care (groom.ts, docs/groom.md): the run of standing beats is staged per frame (a toothbrush scrubbing
  // the teeth zone by zone, a comb / hairbrush stroking front to back, the hands rubbed, water splashed on the face, the
  // scalp scratched, a hat put on / taken off, the hair tied up), the hands solved onto the head / face each frame
  const groomRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || hopRun || ballRun || greetRun || gymRun || tableRun || choreRun || marchRun || prayRun || phoneRun || handRun || boardRun || reactRun || chairRun || fallRun || acroRun || instRun || toolRun || stairRun || planAnchor(decision.plan) ? undefined : groomRunOf(decision);
  const groomBeats = new Set(groomRun?.beats.map((b) => b.beatIndex) ?? []);
  let groomOn: boolean | undefined;
  const grooms: ClipGroom[] = [];
  const groomHeld: ClipHeld[] = [];
  const lookRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || ballRun || greetRun || gymRun || tableRun || choreRun || marchRun || prayRun || phoneRun || handRun || boardRun || reactRun || chairRun || fallRun || acroRun || instRun || toolRun || stairRun || groomRun ? undefined : handLookRunOf(decision);
  const lookBeats = new Set(lookRun?.beats.map((b) => b.beatIndex) ?? []);
  let lookOn: boolean | undefined;
  /** Gaze windows (the eyes on the held thing) and held props of the hand-look run. */
  const gazeWins: ClipGaze[] = [];
  const lookHeld: ClipHeld[] = [];
  /** Held props of the instrument run (the guitar, violin and bow, trumpet, sticks). */
  const instHeld: ClipHeld[] = [];
  let dance: DancePlan | undefined = opts.noDance || spinNoDance ? undefined : planDance(decision, beats);
  if (dance && (robotBeats.size || instBeats.size || toolBeats.size || swimBeats.size || hopBeats.size || groomBeats.size || ballBeats.size || greetBeats.size || gymBeats.size || tableBeats.size || choreBeats.size || swingBeats.size || doorBeats.size || marchBeats.size || prayBeats.size || phoneBeats.size || handBeats.size || fbBeats.size || boardBeats.size || reactBeats.size || jyBeats.size || fwBeats.size || flowBeats.size || mlbBeats.size)) {
    const keep = dance.runs.map((run) => !run.some((p) => p.beats.some((b) => robotBeats.has(b) || instBeats.has(b) || toolBeats.has(b) || swimBeats.has(b) || hopBeats.has(b) || groomBeats.has(b) || ballBeats.has(b) || greetBeats.has(b) || gymBeats.has(b) || tableBeats.has(b) || choreBeats.has(b) || swingBeats.has(b) || doorBeats.has(b) || marchBeats.has(b) || prayBeats.has(b) || phoneBeats.has(b) || handBeats.has(b) || fbBeats.has(b) || boardBeats.has(b) || reactBeats.has(b) || jyBeats.has(b) || fwBeats.has(b) || flowBeats.has(b) || mlbBeats.has(b))));
    dance = keep.some(Boolean) ? { ...dance, runs: dance.runs.filter((_, r) => keep[r]), closers: dance.closers.filter((_, r) => keep[r]) } : undefined;
  }
  // 100STYLE gait / idle style (absent = none of this runs: output identical to before); never on dances or anchored
  // named moves (the card and the beat grid own those)
  // clapping (clap.ts, docs/clap.md): the run of clapping beats on the spot is staged per frame (the palms striking
  // at the style's rate and height, the trunk / head / knee bounce of the style); never inside a dance or a card
  const clapRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || ballRun || greetRun || gymRun || tableRun || choreRun || marchRun || prayRun || phoneRun || handRun || boardRun || reactRun || chairRun || fallRun || acroRun || lookRun || groomRun || instRun || toolRun || stairRun || dance?.runs.length || planAnchor(decision.plan) ? undefined : clapRunOf(decision);
  const clapBeats = new Set(clapRun?.beats.map((b) => b.beatIndex) ?? []);
  let clapOn: boolean | undefined;
  // boxing (box.ts, docs/box.md): the run of boxing beats on the spot is staged per frame (the stance, the guard, the
  // bounce, punches that snap out and back with the trunk turning into them); never inside a dance or a card
  const boxRun = robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || ballRun || greetRun || gymRun || tableRun || choreRun || marchRun || prayRun || phoneRun || handRun || boardRun || reactRun || chairRun || fallRun || acroRun || lookRun || groomRun || clapRun || instRun || toolRun || stairRun || dance?.runs.length || planAnchor(decision.plan) ? undefined : boxRunOf(decision);
  const boxBeats = new Set(boxRun?.beats.map((b) => b.beatIndex) ?? []);
  let boxOn: boolean | undefined;
  const s100 = dance?.runs.length || planAnchor(decision.plan) || robotRun || swimRun || flowRun || mlbRun || jyRun || fwRun || fbRun || swingRun || doorRun || hopRun || ballRun || greetRun || gymRun || tableRun || choreRun || marchRun || prayRun || phoneRun || handRun || boardRun || reactRun ? undefined : style100Of(decision, opts);
  const s100Gait = s100 && s100.layers.gait ? s100 : undefined;
  const danceStart = new Map<number, DancePhasePlan[]>();
  const danceSkip = new Set<number>();
  const danceCloser = new Map<number, number>();
  (dance?.runs ?? []).forEach((run, r) => {
    danceStart.set(run[0].beatIndex, run);
    for (const p of run) for (const b of p.beats) if (b !== run[0].beatIndex) danceSkip.add(b);
    const closer = dance!.closers[r];
    if (closer !== undefined) { danceSkip.add(closer); danceCloser.set(run[0].beatIndex, closer); }
  });
  // squats scripted one beat per half rep (exercise.ts splitSquatRuns): the first descent plays the whole set
  const exWords = new Map<number, string>();
  if (LEG_CYCLES.on) {
    const words = (b: BeatDecision) => decision.plan.script?.beats[b.beatIndex]?.action ?? decision.plan.beats.find((x) => x.index === b.beatIndex)?.phrase ?? '';
    for (const r of splitSquatRuns(decision.prompt ?? '', beats.map((b) => ({ words: words(b), legs: b.poses.legs ?? 'stand', root: b.root })))) {
      exWords.set(beats[r.first].beatIndex, `does ${r.reps} squats`);
      for (const k of r.rest) danceSkip.add(beats[k].beatIndex);
    }
  }
  // a clip that opens with a dance steps out after half a count (the dancer is on the music)
  const leadIn = opts.leadInMs ?? (dance && beats.length && danceStart.has(beats[0].beatIndex) ? Math.round(dance.countMs / 2) : LEAD_IN_MS + preRoll);
  if (leadIn > 0) push(leadIn, cur, -1, 'rest', 'linear');

  // self-correct custom part poses (absent = library only)
  for (const bd of beats) for (const cp of bd.customPoses ?? []) registerCustomPose(cp);
  const effective = resolvePoses(beats);
  // action timing (docs/gen-bench.md "Action timing", beat-effort.ts / strike.ts): each beat's effort and role on a
  // generic clip (a strike, the beat that loads it, the one that recovers from it); absent = none of it runs
  const efforts: Map<number, BeatEffort> | undefined = genericClip && (effortTimeOn() || strikePathOn() || strikeDriveOn() || strikeStanceOn() || effortPaceOn()) ? beatEfforts(decision) : undefined;
  // a fighting strike is thrown from a staggered stance (real: ankles 53 cm apart along the heading, gestures 4): the
  // standing beats up to the last one's recovery stand the foot opposite the striking hand forward (the foot lock steps
  // it there)
  if (efforts && strikeStanceOn()) {
    const fights = beats.map((b, i) => ({ b, i, e: efforts.get(b.beatIndex) })).filter((x) => x.e?.role === 'strike' && x.e.combat && x.e.limb === 'arm');
    // (only from a clip that opens standing in place: after a step of its own the feet already took the script's
    // stance, and a second one stepped both feet at once)
    if (fights.length && beats[0].root === 'stay' && beats.slice(0, fights[0].i).every((b, i) => effective[i].legs === 'stand' || !STANDING.has(effective[i].legs ?? ''))) {
      const last = fights[fights.length - 1].i;
      const end = last + 1 < beats.length && efforts.get(beats[last + 1].beatIndex)?.role === 'recover' ? last + 1 : last;
      const legs = fights[0].b.hand === 'left' ? 'step_right_forward' : 'step_left_forward';
      for (let i = 0; i <= end; i++) if (effective[i].legs === 'stand' && beats[i].root === 'stay' && !beats[i].alternate) effective[i] = { ...effective[i], legs };
    }
  }
  /** The last strike's move time (ms): its recovery's is set from it. */
  let lastStrikeMs = 0;
  /** Strike and load beats (the played-speed guard allows them real strikes' hand speed). */
  const fastBeats = new Set<number>();
  /** Strike beats played with their own phase shape (the next move does not overlap their arrival). */
  const strikeBeats = new Set<number>();
  /** Gait windows [t0, t1] (the idle layer's weight shift is muted there: the gait sways the pelvis itself). */
  const gaitWindows: [number, number][] = [];
  /** Beats staged with footwork of their own (jumps, kicks, spins, throws, floor reaches, kneels, pushes, carries,
   * exercises, stomps): the foot lock leaves them alone (footlock.ts). */
  const ownFeetBeats = new Set<number>();
  /** Foot taps' standing feet (legcycle.ts 'tap'): locked by the foot lock through the tap window. */
  const tapHolds: { foot: 'l' | 'r'; win: [number, number] }[] = [];
  /** The run of consecutive beats playing one leg cycle (HUMANOID_PACE_LEGRUN): its kind, last beat ordinal, ms played. */
  let legRun: { kind?: string; bi: number; ms: number } = { bi: -2, ms: 0 };
  /** Running beats (gait.ts RunGait): the run's window and its flights, for the judge (clip.run). */
  const runs: ClipRun[] = [];
  /** Per gait window (stepping beats only): the absolute swing windows, for the lively stance's foot hand-off. */
  const gaitSwings: { win: [number, number]; swings: { foot: 'l' | 'r'; t0: number; t1: number }[]; yaw?: [number, number]; pivots?: { foot: 'l' | 'r'; t0: number; t1: number }[] }[] = [];
  let lastDanced = false;
  // throws (throw.ts, docs/throw.md): release beats staged as a real throw, the wind-up beat before one ends cocked
  const throwInfo = THROW_STAGING.physical ? throwBeatsOf(decision) : new Map<number, never>();
  // floor reaches (floorreach.ts, docs/floorreach.md): the hand(s) solved down to the target, the feet planted
  const floorInfo = FLOOR_REACH.on ? floorBeatsOf(decision) : new Map<number, never>();
  // pushes / pulls (effort.ts, docs/push.md): the run of beats staged as the effort (stance, body line, hands on)
  const effortInfo = EFFORT_STAGING.on ? effortBeatsOf(decision) : new Map<number, never>();
  // sneaking (sneak.ts, docs/sneak.md): every beat of the sneak keeps the posture, its steps are a sneak walk
  const sneakInfo = SNEAK_STAGING.on ? sneakBeatsOf(decision) : new Map<number, never>();
  // carrying a load (carry.ts, docs/carry.md): the pick-up rises into the carry's hold, every beat after it holds the
  // load (the loaded arm, the trunk lean, a loaded walk) until it is put down; the prop is drawn at the hand
  const carryInfo = carryBeatsOf(decision);
  const carryPickEarly = (() => {
    const pick = [...carryInfo.entries()].find(([, c]) => c.role === 'pick')?.[0];
    // (or no pick-up: the load is held from the first beat)
    if (pick === undefined) return carryInfo.get(beats[0]?.beatIndex ?? -1)?.role === 'hold';
    return beats.every((b) => b.beatIndex >= pick || b.root === 'stay');
  })();
  /** The stance a stance step landed in (stance.ts): its legs pick and joints, held by the next beats that keep the pick. */
  let stanceHold: { legs: string; joints: Partial<JointPose> } | undefined;
  // the script's measurable targets per beat, for the pose fit (pose-fit.ts)
  const fitTargets: BeatTargets[] | undefined = genericClip && (poseFitOn() || twistFitOn()) && decision.plan.script?.beats ? scriptTargets(decision.plan.script.beats, { end: strokeEndOn(), front: strokeFrontOn(), arm: forearmFitOn() }) : undefined;
  beats.forEach((beatIn: BeatDecision, bi: number) => {
    let beat = beatIn;
    if (danceSkip.has(beat.beatIndex)) return;
    if (robotRun && robotBeats.has(beat.beatIndex)) {
      if (beat.beatIndex === robotRun.beats[0]) { robotSegment(robotRun); lastDanced = true; }
      return;
    }
    if (swimRun && swimBeats.has(beat.beatIndex)) {
      if (beat.beatIndex === swimRun.beats[0].beatIndex) swimSegment(swimRun);
      lastDanced = false;
      return;
    }
    if (hopRun && hopBeats.has(beat.beatIndex)) {
      if (beat.beatIndex === hopRun.beats[0].beatIndex) hopSegment(hopRun);
      lastDanced = false;
      return;
    }
    if (fbRun && fbBeats.has(beat.beatIndex)) {
      // (the arms are the staging's: a reach / point pick of the beat would be re-solved at the settle)
      effective[bi] = { ...effective[bi], left_arm: 'rest', right_arm: 'rest' };
      if (beat.beatIndex === fbRun.beats[0].beatIndex) fishBowSegment(fbRun);
      lastDanced = false;
      return;
    }
    if (swingRun && swingBeats.has(beat.beatIndex)) {
      // (the arms are the staging's: a face-touch pick of the beat would be re-solved onto the face at the settle)
      effective[bi] = { ...effective[bi], left_arm: 'rest', right_arm: 'rest' };
      if (beat.beatIndex === swingRun.beats[0].beatIndex) swingSegment(swingRun);
      lastDanced = false;
      return;
    }
    if (doorRun && doorBeats.has(beat.beatIndex)) {
      effective[bi] = { ...effective[bi], left_arm: 'rest', right_arm: 'rest' };
      if (beat.beatIndex === doorRun.beats[0].beatIndex) doorSegment(doorRun);
      lastDanced = false;
      return;
    }
    if (marchRun && marchBeats.has(beat.beatIndex)) {
      effective[bi] = { ...effective[bi], left_arm: 'rest', right_arm: 'rest' };
      if (beat.beatIndex === marchRun.beats[0].beatIndex) marchSegment(marchRun);
      lastDanced = false;
      return;
    }
    if (prayRun && prayBeats.has(beat.beatIndex)) {
      effective[bi] = { ...effective[bi], left_arm: 'rest', right_arm: 'rest' };
      if (beat.beatIndex === prayRun.beats[0].beatIndex) praySegment(prayRun);
      lastDanced = false;
      return;
    }
    if (phoneRun && phoneBeats.has(beat.beatIndex)) {
      // (the arms are the staging's: a hand_to_ear pick of the beat would be re-solved onto the head at the settle)
      effective[bi] = { ...effective[bi], left_arm: 'rest', right_arm: 'rest' };
      if (beat.beatIndex === phoneRun.beats[0].beatIndex) phoneSegment(phoneRun);
      lastDanced = false;
      return;
    }
    if (handRun && handBeats.has(beat.beatIndex)) {
      // (the arms are the staging's: a reach / raise pick of the beat would be re-solved at the settle)
      effective[bi] = { ...effective[bi], left_arm: 'rest', right_arm: 'rest' };
      if (beat.beatIndex === handRun.beats[0].beatIndex) handToolSegment(handRun);
      lastDanced = false;
      return;
    }
    if (flowRun && flowBeats.has(beat.beatIndex)) {
      effective[bi] = { ...effective[bi], left_arm: 'rest', right_arm: 'rest' };
      if (beat.beatIndex === flowRun.beats[0].beatIndex) flowSegment(flowRun);
      lastDanced = false;
      return;
    }
    if (mlbRun && mlbBeats.has(beat.beatIndex)) {
      effective[bi] = { ...effective[bi], left_arm: 'rest', right_arm: 'rest' };
      if (beat.beatIndex === mlbRun.beats[0].beatIndex) mlbSegment(mlbRun);
      lastDanced = false;
      return;
    }
    if (jyRun && jyBeats.has(beat.beatIndex)) {
      effective[bi] = { ...effective[bi], left_arm: 'rest', right_arm: 'rest' };
      if (beat.beatIndex === jyRun.beats[0].beatIndex) jySegment(jyRun);
      lastDanced = false;
      return;
    }
    if (fwRun && fwBeats.has(beat.beatIndex)) {
      effective[bi] = { ...effective[bi], left_arm: 'rest', right_arm: 'rest' };
      if (beat.beatIndex === fwRun.beats[0].beatIndex) fwSegment(fwRun);
      lastDanced = false;
      return;
    }
    if (reactRun && reactBeats.has(beat.beatIndex)) {
      // (the arms are the staging's: a face-touch / cross pick of the beat would be re-solved at the settle)
      effective[bi] = { ...effective[bi], left_arm: 'rest', right_arm: 'rest' };
      if (beat.beatIndex === reactRun.beats[0].beatIndex) reactSegment(reactRun);
      lastDanced = false;
      return;
    }
    if (boardRun && boardBeats.has(beat.beatIndex)) {
      effective[bi] = { ...effective[bi], left_arm: 'rest', right_arm: 'rest' };
      if (beat.beatIndex === boardRun.beats[0].beatIndex) boardSegment(boardRun);
      lastDanced = false;
      return;
    }
    if (ballRun && ballBeats.has(beat.beatIndex)) {
      if (beat.beatIndex === ballRun.beats[0].beatIndex) ballSegment(ballRun);
      lastDanced = false;
      return;
    }
    if (greetRun && greetBeats.has(beat.beatIndex)) {
      if (beat.beatIndex === greetRun.beats[0].beatIndex) greetSegment(greetRun);
      lastDanced = false;
      return;
    }
    if (gymRun && gymBeats.has(beat.beatIndex)) {
      if (beat.beatIndex === gymRun.beats[0].beatIndex) gymSegment(gymRun);
      lastDanced = false;
      return;
    }
    if (tableRun && tableBeats.has(beat.beatIndex)) {
      // (the arms are the staging's: a face-touch pick of the beat would be re-solved onto the face at the settle)
      effective[bi] = { ...effective[bi], left_arm: 'rest', right_arm: 'rest' };
      if (beat.beatIndex === tableRun.beats[0].beatIndex) tableSegment(tableRun);
      lastDanced = false;
      return;
    }
    if (choreRun && choreBeats.has(beat.beatIndex)) {
      // (the arms are the staging's: a face-touch pick of the beat would be re-solved onto the face at the settle)
      effective[bi] = { ...effective[bi], left_arm: 'rest', right_arm: 'rest' };
      if (beat.beatIndex === choreRun.beats[0].beatIndex) choreSegment(choreRun);
      lastDanced = false;
      return;
    }
    if (instRun && instBeats.has(beat.beatIndex)) {
      if (instOn === undefined) instOn = !cur.lift && !cur.floor && !cur.kneel && !cur.effort && feetPlanted(cur.joints);
      if (instOn) {
        if (beat.beatIndex === instRun.beats[0].beatIndex) instrumentSegment(instRun);
        lastDanced = false;
        return;
      }
    }
    if (toolRun && toolBeats.has(beat.beatIndex)) {
      if (toolOn === undefined) toolOn = !cur.lift && !cur.floor && !cur.kneel && !cur.effort && feetPlanted(cur.joints);
      if (toolOn) {
        if (beat.beatIndex === toolRun.beats[0].beatIndex) toolSegment(toolRun);
        lastDanced = false;
        return;
      }
    }
    if (chairRun && chairBeats.has(beat.beatIndex)) {
      if (chairOn === undefined) chairOn = !cur.lift && !cur.floor && !cur.kneel && !cur.effort && feetPlanted(cur.joints);
      if (chairOn) {
        if (beat.beatIndex === chairRun.beats[0].beatIndex) chairSegment(chairRun);
        lastDanced = false;
        return;
      }
    }
    if (acroRun && acroBeats.has(beat.beatIndex)) {
      if (acroOn === undefined) acroOn = !cur.lift && !cur.floor && !cur.kneel && !cur.effort && feetPlanted(cur.joints);
      if (acroOn) {
        if (beat.beatIndex === acroRun.beats[0].beatIndex) acroSegment(acroRun);
        lastDanced = false;
        return;
      }
    }
    if (fallRun && fallBeats.has(beat.beatIndex)) {
      if (fallOn === undefined) fallOn = fallRun.startsDown ? beat.beatIndex === beats[0].beatIndex : fallRun.lieFromFours || fallRun.lieFrom ? !cur.lift && !cur.effort : !cur.lift && !cur.floor && !cur.kneel && !cur.effort && feetPlanted(cur.joints);
      if (fallOn) {
        if (beat.beatIndex === fallRun.beats[0].beatIndex) fallSegment(fallRun);
        lastDanced = false;
        return;
      }
    }
    if (stairRun && stairBeats.has(beat.beatIndex)) {
      if (stairOn === undefined) stairOn = (stairRun.startsTop ? beat.beatIndex === beats[0].beatIndex : true) && !cur.lift && !cur.floor && !cur.kneel && !cur.effort && feetPlanted(cur.joints);
      if (stairOn) {
        if (beat.beatIndex === stairRun.beats[0].beatIndex) stairSegment(stairRun);
        lastDanced = false;
        return;
      }
    }
    if (groomRun && groomBeats.has(beat.beatIndex)) {
      if (groomOn === undefined) groomOn = !cur.lift && !cur.floor && !cur.kneel && !cur.effort && feetPlanted(cur.joints);
      if (groomOn) {
        // (the arms are the staging's: a face-touch pick of the beat would be re-solved onto the face at the settle)
        effective[bi] = { ...effective[bi], left_arm: 'rest', right_arm: 'rest' };
        if (beat.beatIndex === groomRun.beats[0].beatIndex) groomSegment(groomRun);
        lastDanced = false;
        return;
      }
    }
    if (lookRun && lookBeats.has(beat.beatIndex)) {
      if (lookOn === undefined) lookOn = !cur.lift && !cur.floor && !cur.kneel && !cur.effort && feetPlanted(cur.joints);
      if (lookOn) {
        if (beat.beatIndex === lookRun.beats[0].beatIndex) handLookSegment(lookRun);
        lastDanced = false;
        return;
      }
    }
    if (clapRun && clapBeats.has(beat.beatIndex)) {
      if (clapOn === undefined) clapOn = !cur.lift && !cur.floor && !cur.kneel && !cur.effort && feetPlanted(cur.joints);
      if (clapOn) {
        if (beat.beatIndex === clapRun.beats[0].beatIndex) clapSegment(clapRun);
        lastDanced = false;
        return;
      }
    }
    if (boxRun && boxBeats.has(beat.beatIndex)) {
      if (boxOn === undefined) boxOn = !cur.lift && !cur.floor && !cur.kneel && !cur.effort && feetPlanted(cur.joints);
      if (boxOn) {
        if (beat.beatIndex === boxRun.beats[0].beatIndex) boxSegment(boxRun);
        lastDanced = false;
        return;
      }
    }
    const run = danceStart.get(beat.beatIndex);
    if (run && dance) {
      danceSegment(dance, run);
      lastDanced = true;
      return;
    }
    lastDanced = false;
    // a lying beat outside a staged lie run (fall.ts lieRunOf: a later lie-down, or one from a low stance) sits on the floor
    if (LIE_LEGS[effective[bi].legs]) effective[bi] = { ...effective[bi], legs: 'sit' };
    const isLast = bi === beats.length - 1;
    // ---- real motion (docs/motionlib.md): the beat plays a retrieved mocap segment (absent = the pose path) ----
    // one-footed hops (legcycle.ts) are staged by the leg cycle, not a retrieved jump (a two-footed CMU hop was picked
    // for "hops several times on the left foot")
    const cycKind = LEG_CYCLES.on ? legCycleKind(exWords.get(beat.beatIndex) ?? decision.plan.script?.beats[beat.beatIndex]?.action ?? decision.plan.beats.find((x) => x.index === beat.beatIndex)?.phrase ?? '', effective[bi].legs, beat.root, decision.prompt) : undefined;
    const hop1 = cycKind === 'hop';
    // a whole-body exercise (exercise.ts: jumping jacks, jump rope, squats, arm circles) is staged by its cycle: no
    // retrieved take (a CMU jumping-jacks / side-twists take was picked for "do some squats")
    const exer = !!cycKind && isExercise(cycKind);
    // stomps (stomp.ts, docs/stomp.md) are staged by the stomp cycle on the spot: no retrieved take
    const stmp = cycKind === 'stomp' && STOMP_STAGING.on;
    // a throw beat is staged by the throw (a retrieved frisbee / underhand take was picked for "throw a ball")
    const thrInfo = throwInfo.get(beat.beatIndex);
    const thrSettle = thrInfo?.role === 'settle';
    // a spin beat (spin.ts) / a beat of its chain that does not turn again
    const spnInfo = spinInfo.get(beat.beatIndex);
    if (spnInfo?.role === 'still' && beat.root.startsWith('turn_')) beat = { ...beat, root: 'stay' };
    const thr = thrSettle ? undefined : thrInfo;
    // a floor reach / its rise is staged by the reach (planted feet, the hand on the target): no retrieved take, a
    // kneel / sit pick keeps the pose path (a knee goes down: not a planted stance)
    // (a push / pull beat is the effort's: "reaches down to the drawer" is its set, not a floor reach)
    const flrInfo = effortInfo.has(beat.beatIndex) ? undefined : floorInfo.get(beat.beatIndex);
    const flrWords = decision.plan.script?.beats[beat.beatIndex]?.action ?? decision.plan.beats.find((x) => x.index === beat.beatIndex)?.phrase ?? '';
    const flrKneel = FLOOR_KNEEL_LEGS.has(effective[bi].legs) && (FLOOR_KNEEL_RE.test(`${flrWords} ${decision.plan.script?.beats[beat.beatIndex]?.body?.legs ?? ''}`) || cur.legs === effective[bi].legs);
    // a kneel the words name, from standing: staged here as a half-kneel (the foot steps back, the knee goes down)
    const flrStepSide = flrInfo?.role === 'reach' && flrKneel && !thr && !hop1 && beat.root === 'stay' && !cur.lift && effective[bi].legs !== 'sit' && cur.legs !== effective[bi].legs && !cur.floor && feetPlanted(cur.joints) ? (effective[bi].legs === 'kneel_left' ? 'l' as const : 'r' as const) : undefined;
    const flrStepLow = flrStepSide ? solveLowPose(cur.joints, flrInfo!, restJ, feetOf(cur.joints), flrStepSide) : undefined;
    const flrStep = flrStepLow ? flrStepSide : undefined;
    const flrReach = !!flrInfo && flrInfo.role === 'reach' && !thr && !hop1 && beat.root === 'stay' && !cur.lift && (!flrKneel || !!flrStep || !!cur.floor?.stance?.kneel) && (!!cur.floor || feetPlanted(cur.joints)) ? flrInfo : undefined;
    // the beat after a reach (or any beat while down) comes back up on the planted feet
    const flrRise = !flrReach && cur.floor ? cur.floor.fb : undefined;
    if (flrReach || flrRise) {
      beat = { ...beat, root: 'stay' };
      if (flrRise && !STANDING.has(effective[bi].legs)) effective[bi] = { ...effective[bi], legs: 'stand' };
    }
    // a spin beat on its feet is staged by the spin (no retrieved take, no gait / leg cycle: one turn on one foot)
    const spn = spnInfo?.role === 'spin' && !thr && !flrReach && !flrRise && !hop1 && !cur.lift && !cur.floor ? spnInfo : undefined;
    if (spn) beat = { ...beat, root: 'stay' };
    // the rise from a staged kneel is staged too (a retrieved stand-up take slid the kneeling foot ~60 cm)
    const knlRise = KNEEL_STEP.on && !!cur.kneel && beat.root === 'stay' && STANDING.has(effective[bi].legs);
    // a push / pull beat is staged by the effort (no retrieved take, no gait / leg cycle / kneel: its own stance)
    const effInfo = effortInfo.get(beat.beatIndex);
    const effB = effInfo && !thr && !flrReach && !flrRise && !spn && !hop1 && !exer && !cur.lift && !cur.floor && !cur.kneel && (!!cur.effort || feetPlanted(cur.joints)) ? effInfo : undefined;
    if (effB) beat = { ...beat, root: 'stay' };
    // the beat after a push / pull run stands where the run left it: a stand_wide / lunge pick for "eases upright"
    // slid the feet apart on the floor
    if (!effB && cur.effortEnd && beat.root === 'stay' && (effective[bi].legs === 'stand_wide' || effective[bi].legs.startsWith('lunge') || effective[bi].legs.startsWith('step_'))) effective[bi] = { ...effective[bi], legs: 'stand' };
    // a beat holding a load is staged by the carry (a retrieved take's arms swing empty-handed)
    const cryHold = carryInfo.get(beat.beatIndex)?.role === 'hold' && !thr && !flrReach && !flrRise && !spn && !effB && !hop1 && !exer && !cur.lift && !cur.kneel;
    const segChoice = opts.noSegments || hop1 || exer || stmp || thr || flrReach || flrRise || spn || knlRise || effB || cryHold ? undefined : beat.segment;
    const segBudget = beat.timing ? (beat.timing.moveMs ?? 0) + (beat.timing.holdMs ?? 0) : undefined;
    const seg: AdaptedSegment | undefined = segChoice ? adaptSegment(segChoice, libRest, segBudget || undefined) : undefined;
    const segOwned = segChoice && seg && seg.frames.length > 1 ? ownedJoints(segChoice.parts, segChoice.arm) : undefined;
    if (segOwned === 'all') {
      wholeBodySegment(beat, seg!, segBudget);
      return;
    }
    const segPart = segOwned ? { owned: segOwned, last: seg!.frames[seg!.frames.length - 1].joints, parts: ownedParts(segChoice!.parts, segChoice!.arm) } : undefined;
    // root motion: a step/turn beat on standing legs is staged as real stepping (gait.ts); the walk cycle replaces
    // mid-stride/march legs and frozen arm-swing poses (they end in a stance with the arms at rest)
    // in-place leg cycle (legcycle.ts, docs/legcycle.md): march / run / stomp / foot tap / one-footed hops on the spot,
    // from the beat's words (only roots that stay, or a hop root for one-footed hops: never a gait)
    const beatWords = decision.plan.script?.beats[beat.beatIndex]?.action ?? decision.plan.beats.find((x) => x.index === beat.beatIndex)?.phrase ?? '';
    // a throw stays on the spot (its stride is the throw's own) on standing legs (a lunge / step pick is the stride)
    // the beat after a throw ("settles after the throw") stands balanced: the router's lunge / step pick was held to
    // the end of the clip after the follow-through had already stepped through
    if (thrSettle) {
      const lg = effective[bi].legs;
      if (THROW_SETTLE_LEGS.has(lg)) effective[bi] = { ...effective[bi], legs: 'stand' };
      if (beat.root !== 'stay') beat = { ...beat, root: 'stay' };
    }
    if (thr) {
      beat = { ...beat, root: 'stay' };
      const lg = effective[bi].legs;
      // a kneel / sit / squat pick the words do not name stands too (a wind-up beat knelt before a standing throw)
      if (STANDING.has(lg) || lg === 'jump_tuck' || !THROW_LOW_RE.test(beatWords)) effective[bi] = { ...effective[bi], legs: 'stand' };
      // the throw drives both arms and the trunk: their picks (a hand_on_chin "aim", a reach) must not start a
      // hand-to-face contact, a cycle or an aimed-arm pass under it
      effective[bi] = { ...effective[bi], left_arm: 'rest', right_arm: 'rest', spine: 'upright' };
    }
    // a stomping step that cannot walk (from a crouch / a kneel: not gait legs) stomps on the spot instead (it played as
    // a pose blend: no stomp at all)
    const stwSpot = STOMP_STAGING.on && LEG_CYCLES.on && beat.root === 'step_forward' && stompWalkOf(beatWords, beat.root, decision.prompt) && namesStomp(beatWords) && !GAIT_LEGS.has(cur.legs ?? 'stand') && !cur.lift && !cur.floor && !cur.kneel && feetPlanted(cur.joints);
    const legCyc0 = LEG_CYCLES.on && !thr && !spn && !flrReach && !flrRise && !effB && !segPart?.parts.includes('legs') ? legCycleOf(exWords.get(beat.beatIndex) ?? beatWords, effective[bi], stwSpot ? 'stay' : beat.root, beat.tempo, (p, n) => getPose(p, n)?.description, decision.prompt) : undefined;
    // stomps: the count the words name, else the script's, else one (a single foot) / the default; on the spot, from
    // standing legs (a step root / step legs for "stomps the right foot down hard" was an ordinary walking step)
    const legCyc = legCyc0?.stomp ? { ...legCyc0, reps: stompReps(legCyc0.stomp, beat.cycles) } : legCyc0;
    if (legCyc?.stomp) {
      const { steps: _st, ...rest } = beat;
      beat = { ...rest, root: 'stay' };
      // (as 'march' legs: the stomps start from the standing legs before them, a library stand slid a wide stance in)
      if (effective[bi].legs !== 'stand_wide' && effective[bi].legs !== 'stand') effective[bi] = { ...effective[bi], legs: 'march' };
    }
    // one-footed hops replace the two-footed jump: the beat stays on the spot, the cycle does the hops
    if (legCyc?.kind === 'hop') {
      beat = { ...beat, root: 'stay' };
      effective[bi] = { ...effective[bi], legs: 'stand' };
    }
    // an exercise replaces the card's pose-pair cycle (the two key poses blended on the floor slid the feet open and
    // shut) and the hop root / jump legs (one big jump): the cycle does the hops
    if (legCyc && isExercise(legCyc.kind)) {
      const { alternate: _alt, ...rest } = beat;
      beat = { ...rest, root: 'stay' };
      // a squat's trunk lean is the cycle's (a lean_forward pick on top folded the trunk ~80 deg); jacks and rope
      // jumping stay upright (a lean_forward pick hunched the jumper over the rope)
      const sp = effective[bi].spine;
      effective[bi] = { ...effective[bi], legs: 'stand', ...(legCyc.kind !== 'circles' && sp && sp !== 'upright' && sp !== 'proud_chest' ? { spine: 'upright' } : {}) };
    }
    // a beat that finishes / gets ready for an exercise the words name ("finishes on the open landing of the tenth
    // jack") stands at rest: the card's pose-pair cycle on it slid the feet open and shut four more times
    if (LEG_CYCLES.on && !legCyc && !thr && !spn && !flrReach && !flrRise && !segPart && beat.alternate && exerciseMentioned(beatWords, decision.prompt)) {
      const { alternate: _alt, ...rest } = beat;
      beat = { ...rest, root: 'stay' };
      effective[bi] = { ...effective[bi], legs: 'stand', left_arm: 'rest', right_arm: 'rest', spine: 'upright' };
    }
    // the beat before an exercise ("sets the closed starting position") stands on its own legs: the card's custom
    // key-pose legs there (knees bent ~44 deg, feet together) slid the feet into the exercise's stance
    if (LEG_CYCLES.on && !legCyc && bi + 1 < beats.length && effective[bi].legs.startsWith('c_') && beat.root === 'stay') {
      const nb = beats[bi + 1];
      const nk = legCycleKind(decision.plan.script?.beats[nb.beatIndex]?.action ?? decision.plan.beats.find((x) => x.index === nb.beatIndex)?.phrase ?? '', effective[bi + 1].legs, nb.root, decision.prompt);
      if (nk && isExercise(nk)) effective[bi] = { ...effective[bi], legs: 'stand' };
    }
    // a sneak beat (sneak.ts): stand-ish legs take the sneak's crouch (a tiptoe pick on a stepping beat glided the root
    // with no steps: tiptoe legs are not gait legs), the arms come up to the chest unless the words name a hand action,
    // a look down picked for "sneaks" looks ahead
    // a low walk (a crouch / squat pick on a forward / back / side stepping beat that is not a sneak): stepped in the
    // sneak's crouched gait with its arm picks kept (crouch legs are not gait legs: the beat was one 0.35 m slide)
    const lowWalk = lowWalkOn() && !!lively && !sneakInfo.get(beat.beatIndex) && !carryInfo.get(beat.beatIndex) && beat.root.startsWith('step_') && (effective[bi].legs === 'crouch' || effective[bi].legs === 'squat');
    const snkInfo = sneakInfo.get(beat.beatIndex) ?? (lowWalk ? { kind: 'sneak' as const, hands: true } : undefined);
    const snk = snkInfo && !thr && !flrReach && !flrRise && !spn && !effB && !legCyc && !hop1 && !exer && !segPart && !cur.lift && !cur.floor && !cur.kneel ? snkInfo : undefined;
    // a sneak beat whose words step forward (or stop) takes that root: a script put "creeps forward in small steps" on
    // a stay beat and its steps on the next ("pauses close by and listens")
    if (snk && beat.root === 'stay' && SNEAK_STEP_RE.test(beatWords) && !SNEAK_STOP_RE.test(beatWords)) beat = { ...beat, root: 'step_forward', steps: beat.steps ?? 3 };
    else if (snk && beat.root.startsWith('step_') && SNEAK_STOP_RE.test(beatWords) && !SNEAK_STEP_RE.test(beatWords)) beat = { ...beat, root: 'stay' };
    // (a crouch pick on a sneak's stepping beat walks in the sneak's crouch: crouch legs are not gait legs)
    const snkLegs = !!snk && (SNEAK_LEGS.has(effective[bi].legs) || ((effective[bi].legs === 'crouch' || effective[bi].legs.startsWith('c_') || (lowWalk && effective[bi].legs === 'squat')) && beat.root.startsWith('step_')));
    if (snk) {
      const e = { ...effective[bi] };
      if (snkLegs) e.legs = 'stand';
      if (!snk.hands) { e.left_arm = 'rest'; e.right_arm = 'rest'; }
      if (e.head === 'look_down') e.head = 'neutral';
      effective[bi] = e;
    }
    // a beat holding a load (carry.ts): the arms at rest under the carry's hold (a reach_forward / arm_out_side /
    // cross_chest pick held the arm out in front), the trunk upright under its lean (a lean_back / side_bend / slump
    // tipped it), the eyes ahead while walking, standing legs (a crouch / squat pick the words do not name)
    const cry = cryHold && !legCyc && !snk && !cur.floor ? carryInfo.get(beat.beatIndex)! : undefined;
    if (cry) {
      const e = { ...effective[bi] };
      const loaded = loadedSides(cry.spec);
      for (const s of ['l', 'r'] as const) if (loaded.includes(s) || !cry.freeHand) e[s === 'l' ? 'left_arm' : 'right_arm'] = 'rest';
      e.spine = 'upright';
      if (e.head === 'look_down' && beat.root !== 'stay') e.head = 'neutral';
      if (e.legs !== 'stand' && e.legs !== 'stand_wide' && !/\bcrouch\w*|\bsquat\w*|\bkneel\w*|\bsit\w*|\blung\w*/.test(beatWords)) e.legs = 'stand';
      effective[bi] = e;
    }
    // a plain kneel from standing, or the rise from one (docs/turnkneel.md): staged on planted feet
    const knlSide = KNEEL_STEP.on && !effB && !flrReach && !flrRise && !thr && !spn && !hop1 && !legCyc && !segPart?.parts.includes('legs') && beat.root === 'stay' && !cur.kneel && !cur.lift && !cur.floor && (effective[bi].legs === 'kneel_left' || effective[bi].legs === 'kneel_right') && (STANDING.has(cur.legs ?? 'stand') || (lowKneelOn() && cur.legs === 'crouch')) && feetPlanted(cur.joints) ? (effective[bi].legs === 'kneel_left' ? 'l' as const : 'r' as const) : undefined;
    const knlUp = KNEEL_STEP.on && !effB && !!cur.kneel && !flrReach && !flrRise && !thr && !spn && !hop1 && !legCyc && !segPart?.parts.includes('legs') && beat.root === 'stay' && (STANDING.has(effective[bi].legs) || (lowKneelOn() && LOW_KNEEL_FROM.has(effective[bi].legs))) ? cur.kneel : undefined;
    let knlLow: LowPose | undefined;
    let knlState: KneelState | undefined;
    // a stance step (stance.ts, docs/gen-bench.md "Script fidelity"): the named foot steps into a stance and stays there
    const legsWords = decision.plan.script?.beats[beat.beatIndex]?.body?.legs ?? '';
    // legs the script holds ("hold") after a stance step keep its stance (resolvePoses relaxes a step_*_forward stance to stand: it is
    // not HOLDABLE, so the half step the writer asked for lasted one beat)
    if (genericClip && stanceStepOn() && stanceHold && beat.active?.legs === false && beat.root === 'stay' && effective[bi].legs === 'stand' && cur.legs === stanceHold.legs && STANCE_LEGS.has(cur.legs ?? '') && !cur.lift && !cur.floor) effective[bi] = { ...effective[bi], legs: cur.legs! };
    const stc: StanceStep | undefined = genericClip && stanceStepOn() && !snk && !cry && !legCyc && !segPart && !effB && !exer && !stmp && !thr && !spn && !hop1 && !flrReach && !flrRise && !knlSide && !knlUp && !cur.lift && !cur.floor && !cur.kneel && !beat.alternate && GAIT_LEGS.has(cur.legs ?? 'stand') && (beat.root === 'stay' ? beat.active?.legs !== false : true)
      ? stanceStepOf(beat.root, beat.steps, effective[bi].legs, legsWords, (cur.legs ?? 'stand') === 'stand' || cur.legs === 'stand_wide', `${decision.plan.prompt ?? ''} ${beatWords}`) : undefined;
    if (stc) { beat = { ...beat, root: stc.move, steps: 1 }; effective[bi] = { ...effective[bi], legs: stc.legs }; }
    const gk = gaitKindOf(beat.root);
    const gaitOn = !flrReach && !flrRise && ROOT_MOTION.gait && !!gk && GAIT_LEGS.has(effective[bi].legs) && (GAIT_LEGS.has(cur.legs ?? 'stand') || (!!snk && (cur.legs === 'crouch' || (lowWalk && cur.legs === 'squat' && feetPlanted(cur.joints)) || (!!cur.legs?.startsWith('c_') && feetPlanted(cur.joints))))) && !cur.lift;
    // a stomping walk (stomp.ts, docs/stomp.md): "stomps off / away", "stomps forward and points"
    // (a loaded walk's "heavy steps" are the carry's, not stomps)
    const stw = gaitOn && !snk && !cry && gk === 'walk' && stompWalkOf(beatWords, beat.root, decision.prompt);
    if (gaitOn) {
      const e = { ...effective[bi] };
      if (e.legs !== 'stand_wide' && !stc) e.legs = 'stand';
      for (const arm of ['left_arm', 'right_arm'] as const) if (e[arm] === 'swing_forward' || e[arm] === 'swing_back') e[arm] = 'rest';
      // a stepping turn's head and chest lead the turn by themselves (gait.ts): a look / twist toward the turn (or a
      // custom "lead the turn" / "rotate the torso" pose) picked for "turns left" was held after the turn, the figure
      // ending twisted, looking over its shoulder (unless the words ask for a look / twist)
      if (gk === 'turn' && TURN_PIVOT.on) {
        const dir = beat.root === 'turn_left' ? 'left' : 'right';
        const leadC = /^c_.*(?:turn|rotat|lead|twist|look)/;
        if ((e.head === `look_${dir}` || leadC.test(e.head)) && !TURN_LOOK_RE.test(beatWords)) e.head = 'neutral';
        if ((e.spine === `twist_${dir}` || leadC.test(e.spine)) && !/\btwist/.test(beatWords)) e.spine = 'upright';
      }
      effective[bi] = e;
    }
    // a spin lands on standing legs (a stand_wide pick keeps its width; a one-footed card pose ends the spin on the toe)
    if (spn) {
      const lg = effective[bi].legs;
      if (lg !== 'stand' && lg !== 'stand_wide' && !liftedFoot(composePose({ ...effective[bi] }).joints)) effective[bi] = { ...effective[bi], legs: 'stand' };
    }
    const segEffBefore = effective[bi];
    if (segPart) effective[bi] = { ...effective[bi], ...Object.fromEntries(segPart.parts.map((p) => [p, DEFAULT_POSE[p]])) };
    const composed = composePose(effective[bi], warnings);
    const parts = composed.parts;
    // personality: walk arm swing replaces frozen swing poses while the legs march
    const swingArms = style && L.swing && parts.legs.name === 'march' && !legCyc ? (['l', 'r'] as const).filter((s) => SWING_ARM_POSES.has(effective[bi][s === 'l' ? 'left_arm' : 'right_arm'])) : [];
    const effPoses = swingArms.length ? { ...effective[bi], ...Object.fromEntries(swingArms.map((s) => [s === 'l' ? 'left_arm' : 'right_arm', 'rest'])) } : effective[bi];
    let targetJ = composed.joints;
    if (swingArms.length) for (const s of swingArms) for (const j of PART_JOINTS[s === 'l' ? 'left_arm' : 'right_arm']) targetJ[j] = [...libRest[j]] as typeof libRest[typeof j];
    if (style) targetJ = styleJ(targetJ, effPoses, beat.hand);
    // script intensity per part (absent on older decisions: no change)
    if (beat.intensity) targetJ = applyIntensity(targetJ, restJ, effPoses, beat.intensity);
    // a trunk the script moves only a little plays a little (TRUNK_SMALL; a generic clip, opt-in)
    if (genericClip && trunkSizeOn() && beat.intensity?.spine === undefined) {
      const f = trunkSizeFactor(decision.plan.script?.beats[beat.beatIndex]?.body?.spine ?? '', beat.active?.spine === false, effPoses.spine, trunkPrev);
      trunkPrev = { pose: effPoses.spine, f };
      if (f < 1) targetJ = scalePart(targetJ, restJ, effPoses, 'spine', f);
    }
    // liveliness: cap the stock slump / look_down by the emotion intensity; the parametric wave replaces the library wave
    const waveArms = waveP ? (['l', 'r'] as const).filter((s) => effPoses[s === 'l' ? 'left_arm' : 'right_arm'] === 'wave') : [];
    if (lively) {
      // a character the user asked for keeps the stock emotional posture (it carries the persona); otherwise the
      // decision's intensity caps the stock slump / look_down toward real mocap amplitudes
      if (!decision.plan.userPersonality) targetJ = capEmotion(targetJ, restJ, effPoses, lively.intensity, beat.gaze);
      // (a generic clip: the variation keeps the joints in range and the arms out of the body, docs/gen-bench.md "Clearance")
      { const v = varyPose(targetJ, effPoses, vary!, waveArms); targetJ = inRange ? keepInRange(guardArms(v, targetJ), targetJ, true) : v; }
      if (waveArms.length) {
        targetJ = { ...targetJ };
        for (const s of waveArms) Object.assign(targetJ, waveP![s].centre);
      }
    }
    // aimed arms (aim.ts, docs/point.md): a point keeps its world elevation when the torso leans or bows
    targetJ = levelAimedArms(targetJ, effPoses);
    // the hand where the script's arm line puts it (hand-target.ts, docs/gen-bench.md "Script fidelity")
    if (genericClip && handTargetOn() && beat.root === 'stay' && !gaitOn && !beat.alternate && !legCyc && !segPart && !snk && !cry && !thr && !spn && !hop1 && !exer && !stmp && !effB && !flrReach && !flrRise && !cur.floor && !cur.kneel && !cur.lift && !parts.legs.posture && !parts.legs.airborne) {
      const body = decision.plan.script?.beats[beat.beatIndex]?.body;
      for (const arm of ['left_arm', 'right_arm'] as const) {
        if (beat.active?.[arm] === false || parts[arm].cycle?.length || HAND_KEEP.test(effPoses[arm]) || waveArms.includes(arm === 'left_arm' ? 'l' : 'r')) continue;
        const g = handGoalOf(body?.[arm] ?? '');
        const r = g ? placeHandAtGoal(targetJ, arm, g) : undefined;
        if (r) targetJ = { ...targetJ, ...r } as JointPose;
      }
    }
    // the picked pose (library or card) adjusted until it meets the beat's measurable body lines (pose-fit.ts,
    // docs/gen-bench.md "Adjustable poses"): the trunk's twist / lean amounts, the head's pitch, each arm's hand and
    // elbow height, reach and elbow angle; on a generic or anchored clip's standing and walking beats (not a stepping
    // turn's trunk, which leads the turn), outside the staged modules' own poses
    if (fitTargets && !beat.alternate && !legCyc && !segPart && !snk && !cry && !thr && !spn && !hop1 && !exer && !stmp && !effB && !flrReach && !flrRise && !cur.floor && !cur.kneel && !cur.lift && !parts.legs.posture && !parts.legs.airborne) {
      const body = decision.plan.script?.beats[beat.beatIndex]?.body as Record<string, string | undefined> | undefined;
      // (a path verb that is the stroke itself, "snap / swing the hand straight down to the chest", lands on its pose:
      // fitted with HUMANOID_STROKE_END)
      const strokeLine = (t: string) => strokeEndOn() && STROKE_DOWN_RE.test(t) && !REPEAT_PATH_RE.test(t);
      const armSkip = (arm: 'left_arm' | 'right_arm') => !!parts[arm].cycle?.length || FIT_KEEP.test(effPoses[arm]) || waveArms.includes(arm === 'left_arm' ? 'l' : 'r') || (PATH_RE.test((body?.[arm] ?? '').toLowerCase()) && !strokeLine((body?.[arm] ?? '').toLowerCase()));
      const r = fitPose(targetJ as JointPose, fitTargets[beat.beatIndex]?.targets ?? [], { left_arm: armSkip('left_arm'), right_arm: armSkip('right_arm'), spine: !!parts.spine.cycle?.length || (gaitOn && gk === 'turn'), head: !!parts.head.cycle?.length });
      if (r.changed.length) targetJ = r.joints;
    }
    // the sneak posture (sneak.ts): trunk forward, head forward, knees bent, hands up near the chest
    if (snk) targetJ = sneakPose(targetJ, snk.kind, snk.hands, snkLegs);
    // the carry's hold (carry.ts): the loaded arm(s), the trunk lean, the free arm out for balance
    if (cry) targetJ = carryHoldPose(targetJ, cry.spec, cry.freeHand);
    // a stomping walk: resting arms tense (fists low, elbows bent)
    if (stw) targetJ = tenseArms(targetJ, (['l', 'r'] as const).filter((s) => effective[bi][s === 'l' ? 'left_arm' : 'right_arm'] === 'rest'), stompSpec(beatWords, decision.prompt).toddler);
    // in-place leg cycle: the beat lands on both feet (the cycle plays in the hold), driven arms at their swing centre
    if (legCyc) targetJ = legCycleBase(legCyc, targetJ, effective[bi].legs === 'stand' || effective[bi].legs === 'stand_wide' ? targetJ : STANDING.has(cur.legs ?? 'stand') && !cur.lift && kickSide(cur.joints) === undefined && !LIFTED_LEGS.has(cur.legs ?? 'stand') ? cur.joints : undefined);
    // real motion: the segment's parts arrive at its last frame; after a whole-body segment, standing beats keep its legs
    if (segPart) {
      targetJ = { ...targetJ };
      for (const j of segPart.owned) targetJ[j] = [...segPart.last[j]];
    }
    // overhead circle (cycles.ts): the circling arm arrives on the loop at the phase reachable without crossing the
    // head (circleEntryPhase); its own pose is not used
    const circle = beat.alternate?.circle && !segPart ? beat.alternate.circle : undefined;
    const circlePhase = circle ? circleEntryPhase(cur.joints, targetJ, circle) : 0;
    if (circle) targetJ = { ...targetJ, ...overheadCircleArm(circle.arm, circlePhase, circle) } as JointPose;
    const carry = cur.carryLegs && beat.root === 'stay' && !gaitOn && parts.legs.name === (cur.legs ?? 'stand') ? cur.carryLegs : undefined;
    if (carry) targetJ = { ...targetJ, ...carry } as JointPose;
    // a floor reach on a kneel / sit the words name: the trunk and arms solved onto the target over the kneel's legs
    if (flrInfo?.role === 'reach' && flrKneel && !thr && !flrReach) targetJ = solveKneelUpper(targetJ, flrInfo, restJ) ?? targetJ;
    // a throw's wind-up beat gathers the ball at the chest (the set; a dart / chest pass: the aim)
    if (thr?.role === 'windup') targetJ = throwWindupPose(targetJ, thr, restJ);
    // a whole-body floor posture (all fours, posture.ts) after the style / emotion layers: the legs keep the pose's
    // geometry, the trunk levels, the free hands go back onto the floor
    if (parts.legs.posture) targetJ = applyPosture(targetJ, effPoses, dominantOf(beat.hand) ?? undefined);
    // a stance a stance step landed in, held by the beats that keep its legs pick (the library pose would re-step the feet);
    // a new legs pose inside that stance plants its hovering foot (groundStance)
    if (stanceHold && beat.root === 'stay' && !gaitOn && effective[bi].legs === stanceHold.legs && !legCyc && !segPart && !snk && !cry) {
      targetJ = { ...targetJ, ...stanceHold.joints } as JointPose;
    } else if (genericClip && groundStanceOn() && stanceHold && beat.root === 'stay' && !gaitOn && !legCyc && !segPart && !snk && !cry && !thr && !spn && !hop1 && !exer && !stmp && !effB && !flrReach && !flrRise && !cur.lift && !cur.floor && !cur.kneel && !parts.legs.cycle?.length && !parts.legs.airborne && !parts.legs.posture && !parts.legs.repeats && !GROUND_SKIP_LEGS.has(parts.legs.name) && !liftsFoot(`${legsWords} ${beatWords}`)) {
      const g = groundStance(targetJ, cur.joints as JointPose);
      if (g) targetJ = g;
    }
    const thrRelease = thr?.role === 'release' && !gaitOn;
    /** A sneak beat that crouches (or comes up onto the toes) in place: staged on planted feet. */
    const snkMove = !!snk && snkLegs && !gaitOn && beat.root === 'stay' && !beat.alternate && Math.abs(groundOffset(cur.joints, ZERO_ROOT) - groundOffset(targetJ, ZERO_ROOT)) > 0.015 && (cur.sneakHeel !== undefined || feetPlanted(cur.joints));
    let targetBase = applyRootMove(cur.base, beat.root);
    const target: State = { joints: targetJ, base: targetBase, lift: 0 };
    const jump = parts.legs.airborne ?? 0;
    const hop = beat.root === 'hop';
    const step = beat.root.startsWith('step_');
    /** A kick legs pose from standing legs: staged as a real kick (planKick), the leg back down by the beat's end. */
    const kick = KICK_STAGING.physical && !spn && !thrRelease && !flrReach && !flrRise && !gaitOn && !segPart && !jump && !hop && !step && kickSide(targetJ) !== undefined && !cur.lift && (STANDING.has(cur.legs ?? 'stand') ? kickSide(cur.joints) === undefined : canKickFrom(cur.joints));
    const disp = maxDisplacement(cur, target);
    // airborne moves need real time to rise (min 300 ms from the crouch to the apex/landing)
    const via = jump || hop ? [] : viaPath(cur.legs ?? 'stand', parts.legs.name);
    // down to / up from all fours: the contacts stay on their spots (posture.ts foursVia), so the base moves
    const fv = (via.length === 2 || (via.length >= 3 && floorExitOn())) && via.includes('heel_sit') ? foursVia(cur.legs ?? 'stand', parts.legs.name) : undefined;
    const fwdBy = (b: BaseRoot, m: number): BaseRoot => ({ ...b, x: b.x + m * Math.sin((b.yaw * Math.PI) / 180), z: b.z + m * Math.cos((b.yaw * Math.PI) / 180) });
    // a stepping beat that goes down onto all fours: down in place, then the crawl (after the move below)
    const downCrawl = !!fv && beat.root.startsWith('step_') && parts.legs.posture === 'fours';
    if (fv) { targetBase = fwdBy(downCrawl ? cur.base : targetBase, fv.target); target.base = targetBase; }
    // the way into / out of the floor sit (HUMANOID_SIT_PATH): its keys on the feet / seat they keep down
    const sitP = !fv && beat.root === 'stay' && isSitPath(via) ? planSitPath(cur, targetJ, via, safeMid) : undefined;
    if (sitP) { targetBase = sitP.end; target.base = targetBase; }
    // lasso entry from a low arm goes up through a path key (cycles.ts circleRaiseVia): a longer path, more time
    const raiseVia = !!circle && !(jump || hop) && !via.length && circleRaiseNeeded(cur.joints, circle);
    const viaFactor = via.length ? VIA_STRETCH + 0.3 * (via.length - 1) : raiseVia ? VIA_STRETCH : 1;
    let T = transitionMs(beat.tempo, disp, { airborne: !!(jump || hop), step });
    if (style && L.tempo && !(jump || hop || step)) T = Math.round(Math.max(T * style.tempo, (disp * 1000) / MAX_AVG_SPEED));
    if (beat.timing?.moveMs !== undefined && !(jump || hop || step)) {
      // script seconds cover the whole move (a level change included), clamped to the tempo's real range
      T = Math.round(Math.max(scriptMoveMs(beat.tempo, beat.timing.moveMs * (style && L.tempo ? style.tempo : 1)) / viaFactor, (disp * 1000) / MAX_AVG_SPEED));
    }
    // liveliness: per-run timing variation (never faster than the speed cap)
    if (jit && !(jump || hop || step)) T = Math.round(Math.max(T * runTempo * (1 + MOVE_JITTER * (2 * jit() - 1)), (disp * 1000) / MAX_AVG_SPEED));
    // down to / up from all fours takes its time: about 1.8 s through the squat and the heel sit
    if (fv) T = Math.max(T, Math.round((via.length >= 3 ? 500 * via.length : 1800) / viaFactor));
    if (sitP) T = Math.max(T, Math.round(sitP.minMs / viaFactor));
    // an exercise starts from its stance (a small move): the script's seconds for "lowers into the first squat" are
    // the cycle's own (2.4 s of barely moving before the first rep)
    if (legCyc && isExercise(legCyc.kind)) T = Math.min(T, Math.max(450, transitionMs(beat.tempo, disp)));
    // (stomps: the set is a stance, the script's seconds are the stomp's own)
    if (legCyc?.stomp) T = Math.min(T, Math.max(300, transitionMs(beat.tempo, disp)));
    // the set is a quick gather (the script's "winds up" seconds are the whole wind-up, which the release plays)
    if (thr?.role === 'windup') T = Math.min(T, Math.max(THROW_SET_MOVE_MAX_MS, Math.round((disp * 1000) / MAX_AVG_SPEED)));
    // action timing (strike.ts): a strike, its load and its recovery on a plain move get the phase times of real ones
    const eft = efforts?.get(beat.beatIndex);
    const eftOk = !!eft && eft.limb === 'arm' && !(jump || hop || step) && !via.length && !fv && !sitP && !raiseVia && !kick && !spn && !thr && !flrReach && !flrRise && !knlRise && !effB && !cryHold && !hop1 && !exer && !stmp && !carry && !cur.lift && !cur.kneel && !cur.floor && !cur.effort && !segPart && !gaitOn && !legCyc && !beat.alternate && !circle && disp > 0.1;
    const chord = eftOk ? handChord(cur.joints, targetJ) : undefined;
    const strikeB = eftOk && eft!.role === 'strike' && chord!.len > 0.12;
    const loadB = eftOk && eft!.role === 'load', recB = eftOk && eft!.role === 'recover';
    const effT = effortTimeOn() && (strikeB || loadB || recB);
    /** The beat plays its own phase shape: no personality anticipation / overshoot, no anticipate_overshoot. */
    const eftOwn = effT || (strikeB && strikePathOn());
    if (strikeB && eftOwn) strikeBeats.add(beat.beatIndex);
    const eftHeld = eftOk && HELD_RE.test(`${decision.plan.script?.beats[beat.beatIndex]?.action ?? ''} ${decision.plan.script?.beats[beat.beatIndex]?.intent ?? ''}`);
    if (effT) {
      T = strikeB ? strikeMs(chord!.len, eft!.e, EFFORT_STRIKE) : loadB ? loadMs(chord!.len) : recoverMs(lastStrikeMs || strikeMs(chord!.len, 1, EFFORT_STRIKE));
      T = Math.max(T, Math.round((disp * 1000) / (recB ? MAX_AVG_SPEED : STRIKE.avgMax)));
      if (strikeB) lastStrikeMs = T;
      if (strikeB || loadB) fastBeats.add(beat.beatIndex);
    } else if (eft?.role === 'plain' && eftOk && effortPaceOn()) {
      T = Math.round(Math.max(T * Math.min(PACE.hi, Math.max(PACE.lo, 1 + PACE.k * (PACE.mid - eft.e))), (disp * 1000) / MAX_AVG_SPEED));
    }
    // the body behind a strike (strike.ts drivePose): the pelvis turns toward the stroke with the chest on top (and the
    // knees drop STRIKE.dropM, 0 by default), the legs re-solved onto the feet; a load coils it the other way
    if (strikeDriveOn() && (strikeB || loadB)) {
      const eS = strikeB ? eft!.e : (bi + 1 < beats.length ? efforts!.get(beats[bi + 1].beatIndex)?.e : undefined) ?? EFFORT_STRIKE;
      const k = 0.5 + 0.5 * Math.max(0, Math.min(1, (eS - EFFORT_STRIKE) / (1 - EFFORT_STRIKE)));
      let turn = strikeB ? strikeTurn(cur.joints, targetJ) : -STRIKE.coil * (beat.hand === 'left' ? -1 : 1);
      // a stroke the words send straight down (fidelity.ts STROKE_STRAIGHT_RE) turns the body little: its hand comes down
      // the line it started on instead of being carried across by the trunk (HUMANOID_STROKE_FRONT)
      // (and its load does not coil the other way: the hand goes up on the line it will come down)
      const straight = (bix: number | undefined) => bix !== undefined && (['left_arm', 'right_arm'] as const).some((a) => STROKE_STRAIGHT_RE.test((decision.plan.script?.beats[bix]?.body?.[a] ?? '').toLowerCase()));
      if (strokeFrontOn() && straight(strikeB ? beat.beatIndex : beats[bi + 1]?.beatIndex)) turn *= STRAIGHT_TURN;
      // (an arm the turned trunk would close onto the body keeps it from turning that far)
      const tj = targetJ, inside = (p: JointPose) => (['l', 'r'] as const).every((sd) => armIntrusion(p, sd) <= Math.max(0.005, armIntrusion(tj, sd) + 0.005));
      let dj = drivePoseFit(targetJ, k * STRIKE.yawDeg * turn, k * STRIKE.chestDeg * turn, strikeB ? k * STRIKE.dropM : 0, inside);
      // a trunk twist the words size (pose-fit.ts): the pelvis drives, the shoulders end where the words put them
      if (dj !== targetJ && fitTargets && twistFitOn()) {
        const rf = fitPose(dj, (fitTargets[beat.beatIndex]?.targets ?? []).filter((x) => x.part === 'spine'), {}, { spine: true, arms: false });
        if (rf.changed.length && inside(rf.joints)) dj = rf.joints;
      }
      if (dj !== targetJ) { targetJ = dj; target.joints = dj; }
    }
    transitions.push(T);
    if (beat.lead) leads.push({ lead: beat.lead, disp });
    const b = beat.beatIndex;
    // phrase overlap (docs/transitions.md): the previous beat ended with its return to rest; this move starts before
    // the return lands (the return key comes off the base; bakePhraseJoin composes the window after clearArmPaths)
    const phrase = opts.phraseOverlap ?? PHRASE.overlap;
    if (phrase > 0 && bi > 0 && !segPart && keys.length >= 3) {
      const kR = keys[keys.length - 1], kH = keys[keys.length - 2];
      const delta = Math.round(Math.min(0.9, phrase) * (kR.tMs - kH.tMs));
      if (kR.role === 'return' && kR.beatIndex !== b && delta >= PHRASE_MIN_MS) {
        keys.pop();
        t = kH.tMs;
        push(kR.tMs - delta, { joints: kR.joints, base: cur.base, lift: 0 }, kR.beatIndex, 'pose', kH.easing, 'return');
        phraseJoins.push({ kH, kR, k0: keys[keys.length - 1] });
      }
    }
    // beat overlap (docs/gen-bench.md "Flow"): the previous beat arrived on its pose and holds it; this move starts
    // inside that hold, before the arrival has quite landed (bakeBeatJoin composes the two after clearArmPaths), and
    // gets the hold's time, so it lands when it did before. A held pose (the words hold, freeze, pause, wait; a script
    // hold of 0.9 s or more) keeps its hold; a snappy accent lands nearly whole first (BEAT_OVERLAP.snapInto).
    const bo = opts.beatOverlap ?? (beatOverlapOn() ? 1 : 0);
    const boMoveB = !(strikeB || recB) && !(keys.length && strikeBeats.has(keys[keys.length - 1].beatIndex)) && !(jump || kick || spn || thr || flrReach || flrRise || knlRise || effB || cryHold || hop1 || exer || stmp || carry) && !via.length && !fv && !sitP && !raiseVia && !cur.lift && !cur.kneel && !cur.floor && !cur.effort;
    if (bo > 0 && genericClip && bi > 0 && !segPart && keys.length >= 3 && boMoveB && !opts.beatOverlapSkip?.includes(b)) {
      const kH = keys[keys.length - 1], kP = keys[keys.length - 2];
      const a = kH.beatIndex;
      const sb = decision.plan.script?.beats[a];
      const pbt = beats.find((x) => x.beatIndex === a)?.timing?.holdMs;
      const heldA = HELD_RE.test(`${sb?.action ?? decision.plan.beats.find((x) => x.index === a)?.phrase ?? ''} ${sb?.intent ?? ''}`) || (pbt ?? 0) >= BEAT_OVERLAP.heldMs;
      const travelB = hop || step || gaitOn;
      /** Largest leg joint change over the keys (deg). */
      const legsMove = (ks: CompiledPoseKey[]) => Math.max(0, ...ks.flatMap((k) => PART_JOINTS.legs.flatMap((j) => [0, 1, 2].map((x) => Math.abs(k.joints[j][x] - ks[0].joints[j][x])))));
      const legsB = legsMove([{ joints: cur.joints } as CompiledPoseKey, { joints: targetJ } as CompiledPoseKey]);
      const flat = (k: CompiledPoseKey) => !k.lift && k.root.x === kH.root.x && k.root.z === kH.root.z && k.root.yaw === kH.root.yaw;
      const snappy = sb?.accent === 'snappy';
      /** The move starts `into` before kR lands, composed over R = kA .. mid .. kR (bakeBeatJoin), and `gain`s that much time; the keys after kA go. */
      const overlap = (iA: number, kR: CompiledPoseKey, mid: CompiledPoseKey[], into: number, gain: number) => {
        const kA = keys[iA];
        if (!travelB) T = Math.round(Math.min(T + gain, Math.max(T, T * BEAT_OVERLAP.slow)));
        keys.splice(iA + 1);
        t = kA.tMs;
        if (into > 0) {
          push(kR.tMs - into, { joints: kR.joints, base: cur.base, lift: 0 }, a, kR.kind, kA.easing);
          beatJoins.push({ kH: kA, kR, k0: keys[keys.length - 1], lead: BEAT_OVERLAP.leadMs, beat: b, ...(mid.length ? { mid } : {}) });
        } else {
          // (too short to compose: the move starts on the arrival)
          keys.push(kR);
          t = kR.tMs;
        }
        overlapped++;
      };
      // (a bent or narrow stance either side: composed, the weight left the feet for a frame or two, chicken@9101 crouch,
      // sleepy_dog@9102 all fours, jig@9101 bounce, stretch_wake@9102 tiptoe)
      const legsOf = (i: number) => (beats.find((x) => x.beatIndex === i)?.poses.legs ?? 'stand') as string;
      const standing = (n: string) => !BEAT_OVERLAP_BENT.test(n);
      // (a look beat's hold is its fixation: its arrival moves the head and nothing else, and the gaze layer has turned
      // the head early already; overlapped, "look left and right" held the left for 60 ms)
      const bA = beats.find((x) => x.beatIndex === a);
      const kA0 = keys[keys.length - 3];
      const moved = (js: readonly JointName[]) => Math.max(0, ...js.flatMap((j) => [0, 1, 2].map((x) => Math.abs(kP.joints[j][x] - kA0.joints[j][x]))));
      const lookA = !!bA?.gaze && /^look_/.test(bA.poses.head ?? '') && moved(['neck', 'head']) > 10 && moved(JOINTS.filter((j) => j !== 'neck' && j !== 'head')) < 3;
      if (a !== b && !heldA && !lookA && standing(legsOf(a)) && standing(beat.poses.legs ?? 'stand') && !kH.lift && kH.kind === 'hold' && sameJoints(kH.joints, cur.joints) && flat(kH)) {
        const h = kH.tMs - kP.tMs;
        if (!kH.role && kP.beatIndex === a && kP.kind === 'pose' && !kP.role && (sameJoints(kP.joints, kH.joints) || movingHolds.has(kH)) && flat(kP) && h >= BEAT_OVERLAP.minHoldMs) {
          const kA = keys[keys.length - 3], TA = kP.tMs - kA.tMs;
          if (!(kA as { role?: string }).role && (kA.easing ?? 'linear') !== 'linear' && TA >= BEAT_OVERLAP.minMoveMs && (!travelB || BEAT_OVERLAP.travel) && (legsMove([kA, kP]) <= BEAT_OVERLAP.legsDeg || (!travelB && legsB <= BEAT_OVERLAP.legsDeg))) {
            // (1) pose -> hold: the arrival's segment kA -> kP; a snappy accent lands nearly whole. Not with the legs moving
            // in both (composed, the planted feet slide and the weight leaves the feet: chicken@9102, spider_scared@9102)
            const into = Math.round((snappy ? Math.min(BEAT_OVERLAP.snapInto * TA, BEAT_OVERLAP.snapIntoMaxMs) : Math.min(BEAT_OVERLAP.into * TA, BEAT_OVERLAP.intoMaxMs)) * Math.min(1, bo));
            overlap(keys.length - 3, kP, [], into >= PHRASE_MIN_MS / 2 ? into : 0, h + into);
          } else if (kA.role === 'gait' && !travelB && legsB <= BEAT_OVERLAP.legsDeg) {
            // (3) the end of a walk: its last BEAT_OVERLAP.endMs of steps, the next move's legs staying as they are
            let iA = keys.length - 3;
            while (iA > 0 && keys[iA - 1].role === 'gait' && keys[iA - 1].beatIndex === a && kP.tMs - keys[iA - 1].tMs <= BEAT_OVERLAP.endMs) iA--;
            const into = Math.round((kP.tMs - keys[iA].tMs) * BEAT_OVERLAP.endInto * Math.min(1, bo));
            if (iA < keys.length - 3 && into >= PHRASE_MIN_MS) overlap(iA, kP, keys.slice(iA + 1, keys.length - 2), into, h + into);
          }
        } else if (kH.role === 'cycle') {
          // (2) a cycle's end (a wave, a nod): its last BEAT_OVERLAP.endMs
          let iA = keys.length - 2;
          while (iA > 0 && keys[iA].beatIndex === a && keys[iA].role === 'cycle' && kH.tMs - keys[iA].tMs < BEAT_OVERLAP.endMs) iA--;
          const mid = keys.slice(iA + 1, keys.length - 1);
          const into = Math.round((kH.tMs - keys[iA].tMs) * BEAT_OVERLAP.endInto * Math.min(1, bo));
          if (keys[iA].beatIndex === a && keys[iA].role === 'cycle' && into >= PHRASE_MIN_MS && [keys[iA], ...mid].every(flat) && legsMove([keys[iA], ...mid, kH]) <= BEAT_OVERLAP.legsDeg) overlap(iA, kH, mid, into, into);
        }
      }
    }
    const t0 = t;
    if (jump || hop || kick || spn || thr || flrReach || flrRise || knlRise || effB || cryHold || hop1 || exer || stmp || carry || cur.lift || cur.kneel || cur.floor || cur.effort) ownFeetBeats.add(b);
    // down on all fours or getting up from them: the shins lie on the floor, not planted feet
    if (KNEES_DOWN.has(effective[bi].legs) || (bi > 0 && KNEES_DOWN.has(effective[bi - 1].legs))) ownFeetBeats.add(b);
    const easeKey = effT ? (strikeB ? STRIKE.ease : loadB ? LOAD.ease : RECOVER.ease) : moveEasing(opts.ease, opts.ease === 'measured' ? easeClassOf(bi > 0 ? effective[bi - 1] : DEFAULT_POSE, effPoses) : null, BEAT_EASING_TO_KEY[beat.easing] ?? 'ease_in_out');
    const overshoot = beat.easing === 'anticipate_overshoot' && !eftOwn;
    // personality: a plain move (no jump/hop/step/level change) arrives with the profile's overshoot and, when the
    // script asks for anticipation, a wind-up scaled by exaggeration x energy
    // a throw's set flows into the release's wind-up: no overshoot or anticipation around it
    const plain = !!style && !(jump || hop || step) && !via.length && disp > 0.15 && thr?.role !== 'windup';
    const ovAmt = thr?.role === 'windup' || eftOwn ? 0 : overshoot ? OVERSHOOT_AMOUNT : plain && L.overshoot && style!.overshoot >= 0.02 ? style!.overshoot : 0;
    const antLevel = decision.plan?.script?.beats[beat.beatIndex]?.anticipation ?? 'none';
    const antAmt = thr?.role === 'windup' || eftOwn ? 0 : overshoot ? ANTICIPATION_AMOUNT : plain && L.anticipation && disp > 0.2 ? Math.min(0.15, (PERSONALITY_ANTICIPATION[antLevel] ?? 0) * style!.anticipation) : 0;
    // the overshoot and the arc lengthen the path: give the move that much more time (keeps peak speeds real)
    if (plain && !overshoot && !eftOwn) T = Math.round(T * (1 + 0.75 * ovAmt + (L.arcs ? 0.04 * style!.arcs : 0)));
    let moveStart = t0;
    /** Hold after landing: the script's seconds (clamped) when given, else the hold choice. */
    let holdT = beat.timing?.holdMs !== undefined ? scriptHoldMs(beat.timing.holdMs) : holdMs(beat.hold, beat.tempo);
    if (style && L.tempo && beat.timing?.holdMs === undefined) holdT = Math.round(holdT * style.tempo);
    if (jit && holdT > 0) holdT = Math.round(holdT * (1 + HOLD_JITTER * (2 * jit() - 1)));
    // a throw's set is a breath, not a pose held: the release winds up from it in one go
    if (thr?.role === 'windup') holdT = Math.min(holdT, THROW_SET_HOLD_MAX_MS);
    // a strike is recovered at once and a load runs into its strike (real: no hold either side); unless the words hold
    if (effT && !eftHeld && (strikeB || loadB)) holdT = Math.min(holdT, strikeB ? STRIKE.holdMs : LOAD.holdMs);
    let landed: State = target;
    let moveEnd: number;
    /** The crouch before a jump / hop (the countermovement's end). */
    let prepState: State | undefined;
    /** The last jump's rise out of the landing bend (absolute times), not yet pushed. */
    let pendingRise: JumpFrame[] | undefined;
    /** A throw's window (its stride / step-through: the lively stance fades out like in a gait). */
    let legWinT: [number, number] | undefined;
    /** A floor reach's / rise's window (planted frames, played raw). */
    let flrWin: [number, number] | undefined;
    /** A push / pull beat's window (its frames, played raw) and the run's state after it. */
    let effWin: [number, number] | undefined;
    let effState: EffortState | undefined;

    // a stepping beat on all fours from all fours (posture.ts planCrawl): a contralateral crawl on planted hands / knees
    const crawlOn = parts.legs.posture === 'fours' && beat.root.startsWith('step_') && cur.legs === 'all_fours' && !cur.lift && !gaitOn;
    if (crawlOn) {
      const plan = planCrawl({ posed: targetJ, start: cur.base, move: beat.root, steps: beat.steps ?? 2, tempo: beat.tempo });
      plan.frames.forEach((f, k) => push(t0 + f.tMs, { joints: f.joints, base: f.base, lift: 0, y: f.y }, b, 'pose', 'linear', k === plan.frames.length - 1 ? undefined : 'gait'));
      targetBase = plan.endBase;
      landed = { joints: keys[keys.length - 1].joints, base: targetBase, lift: 0 };
      moveEnd = t0 + plan.durationMs;
      gaitWindows.push([t0, moveEnd]);
      // played raw: the overlap lag would lift the planted hands off their spots
      realWindows.push({ t0, t1: moveEnd, fade: 60, joints: 'all' });
    } else if (gaitOn) {
      // 1-3. gait: N steps / side steps / stepping turn, dense keys with planted feet
      // style100: the measured style's ratios to 100STYLE Neutral scale the tempo's step time and length
      // a sneak: its own slow, short steps (the tempo scales them a little)
      // a run (gait.ts RunGait): flights between the steps, a pumping arm swing, its own cadence and step length
      const sb = decision.plan.script?.beats[beat.beatIndex];
      const runB = runGaitOn() && !!lively && gk === 'walk' && !snk && !stw && !cry && (beat.steps ?? 1) >= 2 && (RUN_RE.test(`${beatWords} ${sb?.body?.legs ?? ''}`) || (runWordsOn() && HURRY_RE.test(beatWords))) && !RUN_NOT_RE.test(beatWords);
      const [stepBase, strideBase] = runB ? [RUN_STEP_MS[beat.tempo] ?? RUN_STEP_MS.normal, RUN_STRIDE_M[beat.tempo] ?? RUN_STRIDE_M.normal] : snk ? [Math.min(SNEAK[snk.kind].stepMs * (beat.tempo === 'slow' ? 1.1 : beat.tempo === 'snappy' ? 0.85 : 1), lowWalk && paceLowWalkOn() ? LOW_WALK_STEP_MS : Infinity), SNEAK[snk.kind].stride] : stw ? [stompWalkStepMs(beat.tempo), STOMP_WALK.stride] : styledGait(GAIT_STEP_MS[beat.tempo] ?? GAIT_STEP_MS.normal, GAIT_STRIDE_M[beat.tempo] ?? GAIT_STRIDE_M.normal, s100Gait);
      // a loaded walk (carry.ts): slower, shorter steps
      const cg = cry ? carryGait(cry.spec) : undefined;
      const stepMs = Math.round(stepBase * (style && L.tempo ? style.tempo : 1) * GAIT_KIND_TIME[gk!] * (cg?.stepK ?? 1));
      const strideM = (beat.steps !== undefined ? strideBase * GAIT_KIND_STRIDE[gk!] : LEGACY_STEP_M) * (cg?.strideK ?? 1);
      const cLoaded = cry ? loadedSides(cry.spec) : [];
      const turnDeg = gk === 'turn' ? (beat.turnDeg ?? TURN_DEG) * (beat.root === 'turn_left' ? 1 : -1) : 0;
      const lead: 'l' | 'r' = beat.root === 'step_right' || beat.root === 'turn_right' || (gk !== 'side' && gk !== 'turn' && beat.poses.legs === 'step_right_forward') ? 'r' : 'l';
      const pstG = opts.playStretch?.[b];
      stretchable.add(b);
      const upperMs = Math.round(transitionMs(beat.tempo, maxDisplacement(cur, { joints: targetJ, base: cur.base, lift: 0 })) * (pstG ?? 1));
      const plan = planGait({
        move: beat.root, startJoints: cur.joints, startBase: cur.base, target: targetJ, steps: beat.steps ?? 1, strideM, turnDeg, stepMs, upperMs, lead: stc ? stc.foot : lead,
        ...(stc ? { stance: { foot: stc.foot, stagger: stc.stagger } } : {}),
        swing: { l: !snk && !cLoaded.includes('l') && effective[bi].left_arm === 'rest', r: !snk && !cLoaded.includes('r') && effective[bi].right_arm === 'rest' }, armScale: (style ? style.armAmp : 1) * (s100Gait?.arm ?? 1), ...(opts.walkArms ? { walkArms: opts.walkArms } : {}),
        ...(snk ? { sneak: sneakGait(snk.kind), bobScale: 0.5, bobMean: 'keep' as const } : {}),
        ...(stw ? { stomp: { ...STOMP_WALK.gait }, armScale: STOMP_WALK.armScale } : {}),
        ...(cg ? { carry: { swayM: cg.swayM, rollDeg: cg.rollDeg }, armScale: (style ? style.armAmp : 1) * cg.freeSwing } : {}),
        ...(runB ? { run: RUN_GAIT } : {}),
        ...(s100Gait && !snk && !runB ? { bobScale: s100Gait.bounce, ...(s100Gait.bobMean ? { bobMean: s100Gait.bobMean } : {}), ...(s100Gait.layers.posture ? { leanDeg: s100Gait.leanDeg, headDeg: s100Gait.headDeg, ...(s100Gait.crouchM ? { crouchM: s100Gait.crouchM } : {}), ...(s100Gait.postureFill ? { postureFill: true } : {}) } : {}) } : {}),
      });
      transitions[transitions.length - 1] = stepMs;
      if (plan.pivots?.length) turnRecs.push({ k0: keys.length, pivots: plan.pivots.map((p) => ({ foot: p.foot, t0: t0 + p.t0, t1: t0 + p.t1 })) });
      if (genericArms && gaitClearOn()) clearGaitArms(plan.frames, cur.joints);
      plan.frames.forEach((f, k) => {
        const lastF = k === plan.frames.length - 1;
        push(t0 + f.tMs, { joints: f.joints, base: f.base, lift: f.lift ?? 0 }, b, 'pose', 'linear', lastF ? undefined : 'gait');
      });
      targetBase = plan.endBase;
      landed = { joints: keys[keys.length - 1].joints, base: targetBase, lift: 0 };
      moveEnd = t0 + plan.durationMs;
      gaitWindows.push([t0, moveEnd]);
      if (runB) runs.push({ t0: Math.round(t0), t1: Math.round(moveEnd), air: (plan.flights ?? []).map((f) => [Math.round(t0 + f.t0), Math.round(t0 + f.t1)] as [number, number]), dyn: true });
      gaitSwings.push({ win: [t0, moveEnd], swings: plan.swings.map((w) => ({ foot: w.foot, t0: t0 + w.t0, t1: t0 + w.t1 })), ...(gk === 'turn' && TURN_PIVOT.on ? { yaw: [cur.base.yaw, plan.endBase.yaw] as [number, number], pivots: (plan.pivots ?? []).map((p) => ({ foot: p.foot, t0: t0 + p.t0, t1: t0 + p.t1 })) } : {}) });
    } else if (spn) {
      // 1-3. spin (spin.ts): prep onto the pivot foot, the turn about its toe (arms in, head spotting), the landing
      const k0 = keys.length;
      stretchable.add(b);
      const plan = planSpin({ startJoints: cur.joints, startBase: cur.base, target: targetJ, turnDeg: spn.turnDeg, kind: spn.kind, ...(spn.pivot ? { pivot: spn.pivot } : {}), tempo: beat.tempo, tempoK: (style && L.tempo ? style.tempo : 1) * (opts.playStretch?.[b] ?? 1), ...(genericArms && spinArmsOn() ? { armPeak: SPIN_ARM_PEAK } : {}) });
      transitions[transitions.length - 1] = Math.round(plan.turnMs[1] - plan.turnMs[0]);
      plan.frames.forEach((f, k) => push(t0 + f.tMs, { joints: f.joints, base: f.base, lift: 0 }, b, 'pose', 'linear', k === plan.frames.length - 1 ? undefined : 'gait'));
      moveEnd = t0 + plan.durationMs;
      targetBase = plan.endBase;
      landed = { joints: keys[keys.length - 1].joints, base: targetBase, lift: 0 };
      holdT = Math.min(holdT, SPIN_HOLD_MAX_MS);
      legWinT = [t0, moveEnd];
      gaitWindows.push(legWinT);
      gaitSwings.push({ win: legWinT, swings: plan.swings.map((w) => ({ foot: w.foot, t0: t0 + w.t0, t1: t0 + w.t1 })) });
      // the upper body plays raw (the spotting head, the arms: no overlap lag); the legs and the root keep the layers
      // (the lively stance hands its foot placement off like in a walk: the free foot in its swing)
      realWindows.push({ t0, t1: moveEnd, fade: 80, joints: SPIN_RAW_JOINTS });
      spinRecs.push({ pivot: plan.pivot, k0, k1: keys.length - 1, turn0: t0 + plan.turnMs[0], turn1: t0 + plan.turnMs[1], end: moveEnd });
    } else if (thrRelease) {
      // 1-3. throw (throw.ts): wind-up with the stride, whip to the release (the key moment), follow-through, finish
      const plan = planThrow(cur.joints, cur.base, thr!, restJ, { step: !cur.lift && STANDING.has(parts.legs.name) && (STANDING.has(cur.legs ?? 'stand') || canThrowStepFrom(cur.joints)), tempo: beat.tempo });
      plan.frames.forEach((f, k) => push(t0 + f.t, { joints: f.joints, base: f.base, lift: 0 }, b, 'pose', 'linear', k === plan.frames.length - 1 ? undefined : f.apex ? 'apex' : 'air'));
      moveEnd = t0 + plan.releaseMs;
      targetBase = plan.endBase;
      landed = { joints: plan.landed, base: targetBase, lift: 0 };
      holdT = Math.min(holdT, THROW_HOLD_MAX_MS);
      legWinT = [t0, t0 + plan.durationMs];
      gaitWindows.push(legWinT);
      // the planned frames play raw for the arms and trunk (the overlap lag held the elbows bent while the shoulders
      // came forward: a chest pass lifted the hands to the face)
      realWindows.push({ t0, t1: t0 + plan.durationMs, fade: 60, joints: ['spine', 'chest', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'] });
      gaitSwings.push({ win: legWinT, swings: plan.swings.map((w) => ({ foot: w.foot, t0: t0 + w.t0, t1: t0 + w.t1 })) });
    } else if (knlSide && (knlLow = solveKneelStance(cur.joints, targetJ, knlSide))) {
      // 1-3. kneel (floorreach.ts solveKneelStance): the foot steps back onto its tucked toes, the knee goes down
      const feet0 = feetOf(cur.joints);
      const fr = plantedMove({ joints: cur.joints, root: { x: 0, y: groundOffset(cur.joints, ZERO_ROOT), z: 0 } }, { joints: knlLow.joints, root: knlLow.root }, feet0, cur.base, Math.max(T, KNEEL_STEP_MS), { sb: knlLow.stance, toeArc: true, weight: KNEEL_WEIGHT, ...plantedArms });
      fr.forEach((f, k) => push(t0 + f.t, { joints: f.joints, base: f.base, lift: 0 }, b, k === fr.length - 1 ? 'pose' : 'hold', 'linear', k === fr.length - 1 ? undefined : 'air'));
      moveEnd = t;
      targetBase = fr[fr.length - 1].base;
      landed = { joints: keys[keys.length - 1].joints, base: targetBase, lift: 0 };
      knlState = { feet: feet0, base0: cur.base, root: knlLow.root, stance: knlLow.stance };
      realWindows.push({ t0, t1: t, fade: 80, joints: 'all' });
    } else if (knlUp) {
      // 1-3. the rise from a staged kneel: up over the front foot, the back foot steps forward to where it stood
      const fr = plantedMove({ joints: cur.joints, root: knlUp.root }, { joints: targetJ, root: { x: 0, y: groundOffset(targetJ, ZERO_ROOT), z: 0 } }, knlUp.feet, knlUp.base0, Math.max(T, KNEEL_STEP_MS), { sa: knlUp.stance, arms: 0.1, toeArc: true, weight: KNEEL_WEIGHT, ...plantedArms });
      fr.forEach((f, k) => push(t0 + f.t, { joints: f.joints, base: f.base, lift: 0 }, b, k === fr.length - 1 ? 'pose' : 'hold', 'linear', k === fr.length - 1 ? undefined : 'air'));
      moveEnd = t;
      targetBase = { ...knlUp.base0 };
      landed = { joints: keys[keys.length - 1].joints, base: targetBase, lift: 0 };
      realWindows.push({ t0, t1: t, fade: 80, joints: 'all' });
    } else if (flrReach || flrRise) {
      // 1-3. floor reach (floorreach.ts): down onto the target with the feet planted, the grasp hold, and the rise
      // (here when no next beat rises); or this beat's rise from the reach (the carrying hand to the waist / chest)
      const fl: FloorState = cur.floor ?? { feet: feetOf(cur.joints), base0: cur.base, root: { x: 0, y: groundOffset(cur.joints, ZERO_ROOT), z: 0 }, fb: (flrReach ?? flrRise)! };
      const fb = (flrReach ?? flrRise)!;
      const push2 = (fr: { t: number; joints: JointPose; base: { x: number; z: number; yaw: number } }[], s0: number, last: boolean) =>
        fr.forEach((f, k) => push(s0 + f.t, { joints: f.joints, base: f.base, lift: 0 }, b, k === fr.length - 1 && last ? 'pose' : 'hold', 'linear', k === fr.length - 1 && last ? undefined : 'air'));
      const lowOf = (j: JointPose, root: { x: number; y: number; z: number }): State => { const w = toWorld(fl.base0, root.x, root.z); return { joints: j, base: { x: w.x, z: w.z, yaw: fl.base0.yaw }, lift: 0 }; };
      /** The rise: the pelvis back over the feet, standing (the carrying hand in front), on the reach's start base. */
      const rise = (fromJ: JointPose, fromRoot: { x: number; y: number; z: number }, to: JointPose, ms: number, carry: boolean, stanceFrom?: Stance): void => {
        const up = carry ? carryPose(to, fb) : to;
        if (stanceFrom?.kneel) ms = Math.max(ms, FLOOR_KNEEL_MOVE_MS);
        const fr = plantedMove({ joints: fromJ, root: fromRoot }, { joints: up, root: { x: 0, y: groundOffset(up, ZERO_ROOT), z: 0 } }, fl.feet, fl.base0, ms, { arms: carry ? 0 : 0.1, sa: stanceFrom, ...plantedArms });
        const s0 = t;
        push2(fr, s0, true);
        landed = { joints: keys[keys.length - 1].joints, base: { ...fl.base0 }, lift: 0 };
      };
      let low: LowPose | undefined;
      if (flrReach) low = flrStepLow ?? solveLowPose(cur.joints, flrReach, restJ, fl.feet, fl.stance?.kneel);
      if (flrReach && low) {
        const Td = Math.max(T, low.stance.kneel ? FLOOR_KNEEL_MOVE_MS : FLOOR_MOVE_MIN_MS);
        // setting a box down: the hands first hold it in front (the router's arms hang at the sides), then lower it
        let fromJ = cur.joints;
        if (flrReach.kind === 'box' && !flrReach.carry && !cur.floor) {
          const held = carryPose(cur.joints, { ...flrReach, carry: true });
          push2(plantedMove({ joints: cur.joints, root: fl.root }, { joints: held, root: fl.root }, fl.feet, fl.base0, FLOOR_BOX_HOLD_MS, { ...plantedArms }), t0, false);
          fromJ = keys[keys.length - 1].joints;
        }
        push2(plantedMove({ joints: fromJ, root: fl.root }, { joints: low.joints, root: low.root }, fl.feet, fl.base0, Td, { sa: fl.stance, sb: low.stance, ...plantedArms }), t, true);
        moveEnd = t;
        landed = lowOf(keys[keys.length - 1].joints, low.root);
        // the grasp: a breath at the target (a stroke for a dog, laces for a shoe)
        const hT = Math.max(FLOOR_HOLD_MIN_MS, Math.min(holdT, FLOOR_HOLD_MAX_MS));
        const hf = holdFrames({ ...low, joints: landed.joints }, flrReach, fl.feet, fl.base0, hT);
        push2(hf, t, false);
        holdT = 0;
        const nx = beats[bi + 1];
        const nextRises = !!nx && !!floorInfo.get(nx.beatIndex) && nx.root === 'stay' && !danceStart.has(nx.beatIndex);
        if (nextRises) {
          cur = { ...cur, floor: { ...fl, root: low.root, fb: flrReach, stance: low.stance } };
        } else {
          // no beat after to rise in: rise here, to the rest pose (the hand keeps what it picked up)
          rise(landed.joints, low.root, restJ, Math.max(FLOOR_MOVE_MIN_MS, Math.round(T * 0.9)), flrReach.carry, low.stance);
        }
        targetBase = landed.base;
      } else {
        // the rise (or a reach the solve cannot do: back up to this beat's target)
        const Tr = Math.max(T, FLOOR_MOVE_MIN_MS);
        // (a carry's rise ends in its hold whatever the arm picks: a raise_overhead "heaves the sack up")
        const carry = (flrRise?.carry ?? false) && (!!fb.hold || fb.hands.every((s) => FLOOR_CARRY_PICKS.test(effPoses[s === 'l' ? 'left_arm' : 'right_arm'])));
        rise(cur.joints, fl.root, targetJ, Tr, carry, fl.stance);
        moveEnd = t;
        targetBase = landed.base;
        cur = { ...cur, floor: undefined };
      }
      flrWin = [t0, t];
      realWindows.push({ t0, t1: t, fade: 80, joints: 'all' });
    } else if (snkMove) {
      // 1-3. into (or out of) the sneak's crouch on planted feet (a joint blend of bent knees slid the feet ~8 cm)
      const k = SNEAK[snk!.kind];
      const heel0 = cur.sneakHeel ?? 0;
      const feet0 = flatFeet(feetOf(cur.joints), heel0);
      const fr = plantedMove({ joints: cur.joints, root: { x: 0, y: groundOffset(cur.joints, ZERO_ROOT), z: 0 } }, { joints: targetJ, root: { x: 0, y: groundOffset(targetJ, ZERO_ROOT), z: 0 } }, feet0, cur.base, Math.max(T, 600), { sa: { feet: feet0, heel: heel0, ko: cur.sneakHeel !== undefined ? 8 : 0 }, sb: { feet: feet0, heel: k.heel, ko: 8 }, ...plantedArms });
      fr.forEach((f, k2) => push(t0 + f.t, { joints: f.joints, base: f.base, lift: 0 }, b, k2 === fr.length - 1 ? 'pose' : 'hold', 'linear', k2 === fr.length - 1 ? undefined : 'air'));
      moveEnd = t;
      landed = { joints: keys[keys.length - 1].joints, base: targetBase, lift: 0 };
    } else if (effB) {
      // 1-3. push / pull (effort.ts): into the staggered stance, the drive pulses, standing again at the run's end
      const plan = planEffort(effB, cur.joints, cur.base, restJ, T + holdT, beat.tempo, cur.effort);
      plan.frames.forEach((f, k) => push(t0 + f.t, { joints: f.joints, base: f.base, lift: 0 }, b, k === plan.frames.length - 1 ? 'pose' : 'hold', 'linear', k === plan.frames.length - 1 ? undefined : 'air'));
      moveEnd = t;
      holdT = 0;
      targetBase = plan.endBase;
      landed = { joints: keys[keys.length - 1].joints, base: targetBase, lift: 0 };
      effState = plan.state;
      effWin = [t0, t];
      // the upper body plays raw (the hands stay on the door / rope: no overlap lag); the legs and the root keep the
      // layers (the lively stance hands its foot placement off in the effort's steps, like in a walk)
      realWindows.push({ t0, t1: t, fade: 80, joints: ['spine', 'chest', 'neck', 'head', 'l_shoulder', 'l_elbow', 'l_wrist', 'r_shoulder', 'r_elbow', 'r_wrist'] });
      gaitWindows.push([t0, t]);
      gaitSwings.push({ win: [t0, t], swings: plan.swings.map((w) => ({ foot: w.foot, t0: t0 + w.t0, t1: t0 + w.t1 })) });
    } else if (kick) {
      // 1-3. kick (physical, planKick): wind-up, snap through the contact, follow-through, the leg back down
      const windup = Math.round(Math.min(KICK_WINDUP.max, Math.max(KICK_WINDUP.min, T * KICK_WINDUP.share)));
      const plan = planKick(cur.joints, targetJ, windup, STANDING.has(cur.legs ?? 'stand') ? undefined : withLegs(cur.joints, 'stand'));
      plan.frames.forEach((f, k) => push(t0 + f.t, { joints: f.joints, base: targetBase, lift: 0 }, b, 'pose', 'linear', k === plan.frames.length - 1 ? undefined : f.peak ? 'apex' : 'air'));
      moveEnd = t0 + plan.peakMs;
      landed = { joints: plan.landed, base: targetBase, lift: 0 };
      holdT = Math.min(holdT, KICK_HOLD_MAX_MS);
    } else {
    // arm speed budget (docs/gen-bench.md "Arm paths"): a plain move on a generic clip takes at least the time its
    // hands need to stay under ARM_SPEED.peak on the path they will play (anticipation -> overshoot, through the
    // arm-path via-keys): a snappy two-arm raise from rest swung the hands at 6-7 m/s
    if (armBudget && !jump && !hop && !step && !via.length && !raiseVia && disp > 0.2) {
      const frac = overshoot || antAmt >= 0.02 ? (overshoot ? ANTICIPATION_FRAC : 0.2) : 0;
      const antJ = frac ? guardArms(blendJoints(cur.joints, targetJ, -antAmt), cur.joints) : cur.joints;
      const endJ = ovAmt > 0 ? guardArms(blendJoints(cur.joints, targetJ, 1 + ovAmt), targetJ) : strikeB && strikePathOn() ? guardArms(strikePast(cur.joints, targetJ), targetJ) : targetJ;
      const ease = overshoot ? OVERSHOOT_EASING : ovAmt > 0 ? 'ease_in_out' : easeKey;
      const capPeak = effT && strikeB ? STRIKE.peak : effT && loadB ? Math.min(ARM_SPEED.peak, STRIKE.loadPeak * STRIKE.peak) : ARM_SPEED.peak;
      const r0 = { ...cur.base, y: 0 }, r1 = { ...(ovAmt > 0 ? { ...blendBase(cur.base, targetBase, 1 + ovAmt * 0.5), yaw: targetBase.yaw } : targetBase), y: 0 };
      const need = (1000 * handPeakPerUnit(projectFeasible(antJ, FIX_TOL / 2), projectFeasible(endJ, FIX_TOL / 2), ease, armIntrusion, r0, r1)) / capPeak;
      if (need > T * (1 - frac)) T = Math.round(need / (1 - frac));
      const st = opts.armStretch?.[b];
      if (st) T = Math.round(T * st);
      armMoves.push({ b, t0, t1: t0 + T * (1 + SETTLE_FRAC), ...(capPeak !== ARM_SPEED.peak ? { peak: capPeak } : {}) });
    }
    // the same budget on a generic hop (not a physical jump): the arms go from the crouch to the target (or past it) in
    // the flight, about 0.65 T (a snappy hop's 300 ms flight swung lava's "hops onto the left foot" hands 0.9 m in
    // 300 ms, 13 m/s); a longer flight is also nearer a real 25 cm hop's 450 ms
    if (armBudget && hopArmsOn() && hop && !jump && !step && disp > 0.2) {
      const prepJ = withLegs(guardArms(blendJoints(cur.joints, targetJ, overshoot ? -ANTICIPATION_AMOUNT : 0.15), cur.joints), 'crouch');
      const endJ = ovAmt > 0 ? guardArms(blendJoints(cur.joints, targetJ, 1 + ovAmt), targetJ) : targetJ;
      const need = (1000 * handPeakPerUnit(projectFeasible(prepJ, FIX_TOL / 2), projectFeasible(endJ, FIX_TOL / 2), 'ease_in_out', armIntrusion, { ...cur.base, y: 0 }, { ...targetBase, y: 0 })) / ARM_SPEED.peak;
      const flight = (T0: number) => Math.max(T0, Math.max(150, T0 * 0.35) + 300) - Math.max(150, T0 * 0.35);
      if (need > flight(T)) { let T1 = T; while (flight(T1) < Math.min(need, flight(T) * ARM_SPEED.maxStretch) && T1 < 4000) T1 += 10; T = T1; }
      const st = opts.armStretch?.[b];
      // (the check's stretch goes on the flight, HUMANOID_HOP_FLIGHT=0 restores it on T: the flight is
      // max(T, 0.35 T + 300) - max(150, 0.35 T), so 1.6 T left a 312 ms flight at 312 ms and jig's hop took the hands up
      // with the body at 9 m/s)
      if (st && hopFlightOn()) { const f0 = flight(T); let T1 = T; while (flight(T1) < f0 * st && T1 < 4000) T1 += 10; T = Math.max(T1, Math.round(T * st)); }
      else if (st) T = Math.round(T * st);
      armMoves.push({ b, t0, t1: t0 + T * (1 + SETTLE_FRAC) });
    }
    // the played-speed guard's second pass (PLAY_SPEED): the move as a whole takes longer (a hop: its flight too; a
    // physical jump: its crouch, and the arms reach the pose later in the flight, planJump armStretch)
    const pst = opts.playStretch?.[b];
    stretchable.add(b);
    if (pst) {
      if (hop && !jump) { const flight = (T0: number) => Math.max(T0, Math.max(150, T0 * 0.35) + 300) - Math.max(150, T0 * 0.35); const f0 = flight(T); let T1 = T; while (flight(T1) < f0 * pst && T1 < 4000) T1 += 10; T = Math.max(T1, Math.round(T * pst)); }
      else T = Math.round(T * pst);
    }
    // 1. anticipation (or the crouch before a jump/hop)
    if (jump || hop) {
      // the wind-up extrapolates the arms backwards: guarded like the plain anticipation (a hand low in front of the
      // belly would wind up into it)
      // (the played-speed guard on a physical jump whose arms are still too fast in the flight: they start toward the
      // pose in the crouch, 1 - 1 / stretch of the way (at most half), on the anatomical path, instead of winding up)
      const jumpLead = jump && JUMP_STAGING.physical && pst && pst > 1.05 ? Math.min(0.5, 1 - 1 / pst) : 0;
      const leadJ = jumpLead > 0.15 ? (blendPath(cur.joints, targetJ, genericArms ? { detour: true } : undefined)?.(jumpLead) ?? blendJoints(cur.joints, targetJ, jumpLead)) : undefined;
      const prepJ = withLegs(guardArms(leadJ ?? blendJoints(cur.joints, targetJ, overshoot ? -ANTICIPATION_AMOUNT : 0.15), cur.joints), 'crouch');
      const prep: State = { joints: prepJ, base: { ...blendBase(cur.base, targetBase, overshoot ? -ANTICIPATION_AMOUNT : 0), yaw: cur.base.yaw }, lift: 0 };
      // a physically staged jump crouches as long as a real countermovement (JUMP_CROUCH), not 150 ms
      moveStart = t0 + (jump && JUMP_STAGING.physical ? Math.min(JUMP_CROUCH.max, Math.max(JUMP_CROUCH.min, T * JUMP_CROUCH.share)) : Math.max(150, T * 0.35));
      push(moveStart, prep, b, 'anticipation', 'ease_in_out');
      prepState = prep;
    } else if (overshoot || antAmt >= 0.02) {
      const plDof = genericClip && (opts.plateau ?? plateauOn());
      if (plDof) perDof++;
      const ant: State = { joints: guardArms(plDof ? mainMoverBlend(cur.joints, targetJ, -antAmt, PLATEAU_DOF.antThrough) : blendJoints(cur.joints, targetJ, -antAmt), cur.joints), base: { ...blendBase(cur.base, targetBase, -antAmt * 0.5), yaw: cur.base.yaw }, lift: 0 };
      moveStart = t0 + T * (overshoot ? ANTICIPATION_FRAC : 0.2);
      push(moveStart, ant, b, 'anticipation', 'ease_in_out');
    }
    const from: State = cur;
    moveEnd = jump || hop ? Math.max(t0 + T, moveStart + 300) : t0 + T * viaFactor;

    if (jump && JUMP_STAGING.physical && prepState) {
      // 2a. jump (physical): push-off, ballistic flight through the apex, landing bend (planJump)
      const plan = planJump(prepState.joints, targetJ, prepState.base, targetBase, jump + (hop ? 0.08 : 0), { armPath: genericArms, ...(pst ? { armStretch: pst } : {}) });
      // a generic jump's arm path kept out of the torso (JUMP_CLEAR): the gait's clearance over the wind-up key and the
      // jump's frames, eased in from the beat's start (the crouch), so an arm that goes through the body at the take-off
      // has room to turn out
      const prepKey = keys[keys.length - 1];
      if (genericArms && jumpClearOn() && prepKey && prepKey.tMs === moveStart && prepKey.kind === 'anticipation' && moveStart - t0 >= 120) {
        const fr = [{ tMs: t0, joints: cur.joints }, { tMs: moveStart, joints: prepKey.joints }, ...plan.frames.map((f) => ({ tMs: moveStart + f.t, joints: f.joints }))];
        if (clearGaitArms(fr, cur.joints, { fixedFirst: true })) {
          prepKey.joints = fr[1].joints;
          plan.frames.forEach((f, k) => { f.joints = fr[k + 2].joints; });
        }
      }
      for (const f of plan.frames) {
        push(moveStart + f.t, { joints: f.joints, base: f.base, lift: f.lift }, b, f.role === 'land' ? 'hold' : 'pose', 'linear', f.role ?? 'air');
        if (f.role === 'apex') moveEnd = t;
      }
      landed = { joints: plan.land, base: targetBase, lift: 0 };
      if (isLast) {
        // stand back up out of the landing bend: a quick start, a long settle (JUMP_RISE_MS, CMU landings); pushed with
        // the return to rest (step 5), which it overlaps
        pendingRise = plan.rise.map((f) => ({ ...f, t: moveStart + f.t }));
        landed = { joints: withLegs(targetJ, 'stand'), base: targetBase, lift: 0 };
      }
    } else if (jump) {
      // 2a. jump: rise to apex in the tucked pose, brief airtime, land in a crouch.
      const apex: State = { ...target, lift: jump + (hop ? 0.08 : 0) };
      push(moveEnd, apex, b, 'pose', RISE_EASING, 'apex');
      const hold = Math.min(AIR_HOLD_MS, holdT);
      if (hold > 0) push(t + hold, apex, b, 'hold', 'linear', 'apex');
      const land: State = { joints: withLegs(targetJ, 'crouch'), base: targetBase, lift: 0 };
      push(t + Math.max(220, T * 0.45), land, b, 'hold', FALL_EASING, 'land');
      landed = land;
      if (isLast) {
        const rec: State = { joints: withLegs(targetJ, 'stand'), base: targetBase, lift: 0 };
        push(t + T * 0.7, rec, b, 'hold', 'ease_in_out', 'recover');
        landed = rec;
      }
    } else {
      // 2b. hop arc / gait mid key
      if (hop) {
        const mid: State = { joints: midBlend(from.joints, targetJ, 0.5, safeMid), base: blendBase(from.base, targetBase, 0.5), lift: HOP_M };
        push(lerp(moveStart, moveEnd, 0.5), mid, b, 'pose', RISE_EASING, 'apex');
      } else if (via.length) {
        // level change: one continuous move through the via poses (ease in, cruise, ease out), no stop at each
        if (fv) {
          // down to / up from all fours: hands down first, then the knees (posture.ts handsDownVia, heelSitVia, foursVia);
          // two keys between each pair keep the palms that are down in both on the floor (posture.ts replantBetween)
          const states: State[] = [from, ...via.map((v, k): State => {
            const bj = blendJoints(from.joints, targetJ, (k + 1) / (via.length + 1));
            return { joints: v === 'squat' ? handsDownVia(withLegs(bj, v)) : v === KNEEL_UP ? kneelUpVia(bj) : v.startsWith(KNEEL_LIFT.l) || v.startsWith(KNEEL_LIFT.r) ? kneelLiftVia(bj, v.startsWith(KNEEL_LIFT.l) ? 'l' : 'r', +v.slice(-1)) : v === SEAT_TUCK ? withLegs(bj, v) : heelSitVia(bj, heelSitHandZ()), base: fwdBy(from.base, fv.vias[k]), lift: 0 };
          }), { joints: targetJ, base: targetBase, lift: 0 }];
          const n = states.length - 1;
          for (let i = 0; i < n; i++) {
            const a = states[i], c = states[i + 1];
            for (const u of [1 / 3, 2 / 3]) {
              const base = blendBase(a.base, c.base, u);
              push(lerp(moveStart, moveEnd, (i + u) / n), { joints: replantBetween(a, c, u, blendJoints(a.joints, c.joints, u), base), base, lift: 0 }, b, 'pose', i === 0 && u < 0.5 ? PATH_EASING.first : PATH_EASING.mid, 'gait');
            }
            if (i < n - 1) push(lerp(moveStart, moveEnd, (i + 1) / n), c, b, 'pose', PATH_EASING.mid, 'gait');
          }
          realWindows.push({ t0: moveStart, t1: moveEnd, fade: 150, joints: 'all' });
        } else if (sitP) {
          sitP.keys.forEach((k, n) => push(lerp(moveStart, moveEnd, k.u), k.s, b, 'pose', n === 0 ? PATH_EASING.first : PATH_EASING.mid, 'gait'));
          realWindows.push({ t0: moveStart, t1: moveEnd, fade: 150, joints: 'all' });
        } else via.forEach((v, k) => {
          const f = (k + 1) / (via.length + 1);
          const mid: State = { joints: withLegs(midBlend(from.joints, targetJ, f, safeMid), v), base: blendBase(from.base, targetBase, f), lift: 0 };
          push(lerp(moveStart, moveEnd, f), mid, b, 'pose', k === 0 ? (via.length === 1 ? PATH_EASING.first2 : PATH_EASING.first) : PATH_EASING.mid, 'gait');
        });
      } else if (raiseVia && circle) {
        // lasso entry from a low arm: up through the hand-by-the-face path key (cycles.ts circleRaiseVia)
        const mid: State = { joints: { ...blendJoints(from.joints, targetJ, 0.5), ...circleRaiseVia(circle.arm) } as JointPose, base: blendBase(from.base, targetBase, 0.5), lift: 0 };
        push(lerp(moveStart, moveEnd, 0.5), mid, b, 'pose', PATH_EASING.first2, 'clear');
      } else if (beat.root.startsWith('step_') && (parts.legs.name === 'stand' || parts.legs.name === 'stand_wide')) {
        const gaitLegs = beat.root === 'step_forward' ? 'step_left_forward' : beat.root === 'step_back' ? 'step_right_forward' : 'stand_wide';
        const mid: State = { joints: withLegs(midBlend(from.joints, targetJ, 0.5, safeMid), gaitLegs), base: blendBase(from.base, targetBase, 0.5), lift: 0 };
        push(lerp(moveStart, moveEnd, 0.5), mid, b, 'pose', PATH_EASING.first2, 'gait');
      }
      const lastK = keys[keys.length - 1];
      const gaitIn = (lastK.role === 'gait' || lastK.role === 'clear') && lastK.beatIndex === b;
      const inEase = hop && lastK.role === 'apex' ? FALL_EASING : overshoot ? OVERSHOOT_EASING : ovAmt > 0 ? 'ease_in_out' : gaitIn ? (via.length > 1 ? PATH_EASING.last : PATH_EASING.last2) : easeKey;
      if (ovAmt > 0) {
        // 3. overshoot past the target, then settle onto it
        const plDof = genericClip && (opts.plateau ?? plateauOn());
        if (plDof) perDof++;
        const over: State = { joints: guardArms(plDof ? mainMoverBlend(from.joints, targetJ, 1 + ovAmt, PLATEAU_DOF.overThrough) : blendJoints(from.joints, targetJ, 1 + ovAmt), targetJ), base: { ...blendBase(from.base, targetBase, 1 + ovAmt * 0.5), yaw: targetBase.yaw }, lift: 0 };
        push(moveEnd, over, b, 'overshoot', inEase);
        push(t + Math.max(120, T * SETTLE_FRAC), target, b, 'pose', 'ease_in_out');
      } else if (strikeB && strikePathOn()) {
        // 3. a strike: through its target (the arms STRIKE.past further on the stroke's line) and back onto it
        const overJ = guardArms(strikePast(from.joints, targetJ), targetJ);
        // the kinetic chain: the path as dense keys, the hips, legs and trunk running ahead of the arms (CHAIN_LEAD);
        // the single key when a chain key would close an arm onto the body (the clearance passes leave keys this close
        // alone)
        const chain: State[] = [];
        if (strikeDriveOn()) {
          const E = keyEasing(inEase), D = moveEnd - moveStart, n = Math.max(3, Math.round(D / CHAIN_KEY_MS));
          const qa = new Quaternion(), qb = new Quaternion();
          const ends = (['l', 'r'] as const).map((sd) => Math.max(armIntrusion(from.joints, sd), armIntrusion(overJ, sd)));
          for (let k = 1; k < n; k++) {
            const tk = moveStart + (D * k) / n;
            const J = {} as JointPose;
            for (const j of JOINTS) {
              const u = E(Math.min(1, (tk - moveStart) / Math.max(D / 2, D - (CHAIN_LEAD[j] ?? 0))));
              J[j] = clampEuler(j, quatToEuler(slerpExt(eulerToQuat(from.joints[j], qa), eulerToQuat(overJ[j], qb), u)));
            }
            if ((['l', 'r'] as const).some((sd, i) => armIntrusion(J, sd) > Math.max(0.02, ends[i] + 0.01))) { chain.length = 0; break; }
            chain.push({ joints: J, base: blendBase(from.base, targetBase, E(Math.min(1, (tk - moveStart) / Math.max(D / 2, D - (CHAIN_LEAD.hips ?? 0))))), lift: 0 });
          }
        }
        if (chain.length) {
          chain.forEach((st, k) => push(moveStart + ((moveEnd - moveStart) * (k + 1)) / (chain.length + 1), st, b, 'pose', 'linear', 'blend'));
          push(moveEnd, { joints: overJ, base: targetBase, lift: 0 }, b, 'overshoot', 'linear');
        } else push(moveEnd, { joints: overJ, base: targetBase, lift: 0 }, b, 'overshoot', inEase);
        push(t + STRIKE.settleMs, target, b, 'pose', 'ease_in_out');
      } else {
        push(moveEnd, target, b, 'pose', inEase);
      }
      if (downCrawl) {
        const plan = planCrawl({ posed: targetJ, start: targetBase, move: beat.root, steps: beat.steps ?? 2, tempo: beat.tempo });
        const c0 = t;
        plan.frames.forEach((f, k) => k > 0 && push(c0 + f.tMs, { joints: f.joints, base: f.base, lift: 0, y: f.y }, b, 'pose', 'linear', k === plan.frames.length - 1 ? undefined : 'gait'));
        targetBase = plan.endBase;
        landed = { joints: keys[keys.length - 1].joints, base: targetBase, lift: 0 };
        moveEnd = c0 + plan.durationMs;
        gaitWindows.push([c0, moveEnd]);
        realWindows.push({ t0: c0, t1: moveEnd, fade: 60, joints: 'all' });
      }
    }
    }

    const segI0 = segPart ? keys.findIndex((k) => k.tMs === t0) : -1;
    // 4. hold (with cycle oscillation for cyclic poses)
    // a looking-around / searching beat (docs/look.md): the lively gaze plays it as fixations, so a nod / shake picked
    // for "searches from side to side" does not also wobble the head as a sine wave underneath
    const beatText = decision.plan.script?.beats[b]?.action ?? decision.plan.beats.find((x) => x.index === b)?.phrase ?? '';
    const scanBeat = !!lively && !jump && (!!snk || SCAN_RE.test(beatText) || (SCAN_PROMPT_RE.test(decision.prompt) && (beat.gaze === 'away_left' || beat.gaze === 'away_right' || ownLook({ target: targetJ }) !== null)));
    const scanHead = scanBeat && !!parts.head.cycle?.length;
    let legWin: [number, number] | undefined;
    const legDriven = (p: BodyPart) => !!legCyc && (p === 'legs' || (p === 'left_arm' && legCyc.arms.includes('l')) || (p === 'right_arm' && legCyc.arms.includes('r')));
    const cycles = jump || thrRelease || flrWin || effWin ? [] : BODY_PARTS.flatMap((p) => (legDriven(p) || (p === 'head' && scanHead) || (swingArms.length && (p === 'left_arm' || p === 'right_arm') && swingArms.includes(p === 'left_arm' ? 'l' : 'r')) || (waveArms.length && (p === 'left_arm' || p === 'right_arm') && waveArms.includes(p === 'left_arm' ? 'l' : 'r')) ? [] : parts[p].cycle ?? []));
    if (swingArms.length) cycles.push(...walkSwing(style!, parts.legs.cycle ?? [], [...swingArms]));
    if (style) {
      const dom = dominantOf(beat.hand);
      timings.push({ beatIndex: b, arriveMs: moveEnd, holdMs: holdT, flourish: beat.flourish, hand: dom });
      const la = effPoses.left_arm !== 'rest', ra = effPoses.right_arm !== 'rest';
      if (la && ra) secondaryLag.add(dom === 'l' ? 'r' : dom === 'r' ? 'l' : characterTraits(style).secondary);
    }
    const wavePeriod = waveArms.length && !jump && !thrRelease ? (lively?.wave ? WAVE_PERIOD_MS[lively.wave.driver] : getPose('left_arm', 'wave')!.cycle?.[0]?.periodMs ?? 600) * (CYCLE_TEMPO[beat.tempo] ?? 1) : 0;
    if (beat.alternate && !jump && !gaitOn && !thrRelease && !flrWin && !effWin) {
      // self-correct pose-pair cycle (cycles.ts): A -> B -> A ... during the hold (replaces the pose's own cycle)
      const altJ = composePose({ ...effPoses, ...beat.alternate.poses }, warnings).joints;
      const hs = t;
      const frames = beat.alternate.circle ? circleFrames(landed.joints, altJ, beat.alternate, circlePhase) : alternateFrames(landed.joints, altJ, beat.alternate);
      for (const f of frames) push(hs + f.tMs, { joints: f.joints, base: targetBase, lift: 0 }, b, 'hold', f.easing, 'cycle');
      if (beat.alternate.circle && frames.length) cycleLimbs.push([beat.alternate.circle.arm === 'left_arm' ? 'l' : 'r', hs, hs + frames[frames.length - 1].tMs]);
    } else if (!flrWin && !effWin && (cycles.length || wavePeriod || legCyc)) {
      const scale = CYCLE_TEMPO[beat.tempo] ?? 1;
      const cyc = cycles.map((c) => ({ ...c, periodMs: c.periodMs * scale }));
      const periods = [...cyc.map((c) => c.periodMs), ...(wavePeriod ? [wavePeriod] : [])];
      // a leg cycle sets the hold's unit (whole leg periods: the hold ends on both feet); other parts' cycles ramp out
      const maxP = legCyc ? legCyc.periodMs : Math.max(...periods);
      const minP = Math.min(...periods, ...(legCyc ? [legCyc.periodMs * (8 / LEG_KEYS_PER_PERIOD)] : [])) * (wavePeriod ? 0.9 : 1);
      // whole periods, so every cycle is back at 0 when the hold ends
      // a gesture inside a longer sequence repeats less (keeps 3+ beat clips demo-length, under Tier 1's 15 s cap)
      const seqCap = Math.max(CYCLE_REPEATS.none, Math.floor(SEQUENCE_CYCLE_MS / maxP));
      let dur: number;
      let slowOne = false;
      if (beat.cycles !== undefined && beat.cycles > 0) {
        // explicit count from the script ("waves 3 times"), capped
        const n = Math.max(1, Math.min(Math.round(beat.cycles), MAX_CYCLES, Math.floor(SCRIPT_CYCLE_MAX_MS / maxP)));
        dur = n * maxP;
      } else if (beat.timing?.holdMs !== undefined) {
        // script hold in whole periods (at least CYCLE_REPEATS.none; a slow cycle at least one), sequence cap as below
        const minN = !legCyc && maxP >= SLOW_CYCLE_MS && paceSlowCycOn() ? 1 : CYCLE_REPEATS.none;
        const n = Math.min(Math.max(minN, Math.round(holdT / maxP)), beats.length >= SEQUENCE_BEATS ? seqCap : Infinity, Math.floor(SCRIPT_CYCLE_MAX_MS / maxP));
        dur = Math.max(1, n) * maxP;
        slowOne = minN === 1 && n === 1;
      } else {
        const reps = Math.min(CYCLE_REPEATS[beat.hold] ?? CYCLE_REPEATS.none, beats.length >= SEQUENCE_BEATS ? seqCap : Infinity);
        dur = Math.ceil(Math.max(holdMs(beat.hold, beat.tempo), reps * maxP) / maxP - 1e-9) * maxP;
      }
      // a leg cycle without an explicit count runs at least LEG_CYCLE_MIN_MS (a 0.6 s script hold read as 2-3 taps or
      // one step per foot: too short to read as running / tapping), within the per-beat caps
      if (legCyc?.stomp) {
        // stomps: exactly the count (one stomp per period)
        dur = (legCyc.reps ?? 1) * maxP;
      } else if (legCyc && isExercise(legCyc.kind)) {
        // an exercise plays the repetitions the words name, else the script's count, else the kind's default
        // (the per-beat gesture caps would cut "ten jumping jacks" to 6 s)
        // (a script count below the default without words naming one: the default; "jumps continuously" scripted 2)
        const want = legCyc.reps ?? Math.max(beat.cycles !== undefined && beat.cycles > 0 ? Math.round(beat.cycles) : 0, EXERCISE_REPS[legCyc.kind]);
        dur = Math.max(1, Math.min(want, EXERCISE_MAX_REPS, Math.floor(EXERCISE_MAX_MS / maxP))) * maxP;
      } else if (legCyc && !(beat.cycles !== undefined && beat.cycles > 0)) {
        const cap = Math.min(Math.floor(SCRIPT_CYCLE_MAX_MS / maxP), beats.length >= SEQUENCE_BEATS ? Math.max(Math.round(dur / maxP), Math.floor(SEQUENCE_CYCLE_MS / maxP)) : Infinity);
        // (a beat continuing the previous beat's leg cycle: the run's minimum less what the run has played)
        // (a bounce reads in three: BOUNCE_MIN_MS)
        const minRun = legCyc.kind === 'bounce' ? BOUNCE_MIN_MS : LEG_CYCLE_MIN_MS;
        const minMs = paceLegRunOn() && legRun.kind === legCyc.kind && legRun.bi === bi - 1 ? Math.max(0, minRun - legRun.ms) : minRun;
        dur = Math.max(dur, Math.min(cap, Math.ceil(minMs / maxP)) * maxP);
      }
      if (legCyc) legRun = { kind: legCyc.kind, bi, ms: (legRun.kind === legCyc.kind && legRun.bi === bi - 1 ? legRun.ms : 0) + dur };
      // liveliness wave: jittered cycles (+-10% period, +-12% amplitude, a decaying last cycle) swinging the arm
      // between the parametric wave's extremes; the second arm of a two-handed wave trails and is a little smaller
      let wc: { periods: number[]; amps: number[] } | undefined;
      if (wavePeriod) {
        wc = waveCycles(Math.max(1, Math.round(dur / maxP)), wavePeriod, livelyRng(lively!.seed ^ b, 8));
        dur = wc.periods.reduce((a, x) => a + x, 0);
      }
      const ramp = Math.min(dur / 2, (slowOne ? SLOW_ONE_RAMP : CYCLE_RAMP) * maxP);
      // (an exercise / high knees: 32 keys per period, so a 180 ms flight keeps its arc and a fast knee lift its path)
      const step = legCyc?.stomp ? legCyc.periodMs / 40 : legCyc && (isExercise(legCyc.kind) || legCyc.high) ? legCyc.periodMs / 32 : minP / 8;
      const hs = t;
      const exReps = legCyc ? Math.round(dur / legCyc.periodMs) : 1;
      for (let k = 1; hs + k * step < hs + dur - step * 0.5; k++) {
        const env = cycleEnvelope(k * step, dur, ramp);
        let j = addCycles(landed.joints, cyc, k * step, env);
        let legLift = 0, back = 0;
        if (legCyc) ({ joints: j, lift: legLift, back = 0 } = legCycleAt(legCyc, j, k * step, cycleEnvelope(k * step, dur, Math.min(dur / 2, LEG_RAMP * legCyc.periodMs)), exReps, true));
        if (wc) waveArms.forEach((s, i) => Object.assign(j, waveAt(waveP![s], env * swingAt(k * step, wc!, i ? 0.12 * wavePeriod : 0) * (i ? 0.88 : 1))));
        // (a squat: the pelvis goes back over the planted feet)
        const bBase = back ? { ...targetBase, x: targetBase.x - back * Math.sin((targetBase.yaw * Math.PI) / 180), z: targetBase.z - back * Math.cos((targetBase.yaw * Math.PI) / 180) } : targetBase;
        const s: State = { joints: wc ? clampJointsOf(j) : j, base: bBase, lift: legLift };
        push(hs + k * step, s, b, 'hold', 'linear', 'cycle');
      }
      push(hs + dur, landed, b, 'hold', 'ease_in_out', 'cycle');
      // (a generic clip: a cycle that swings an arm into the torso is turned out of it, eased in from the held pose)
      if (genericArms && cycleClearOn()) { let c0 = keys.length - 1; while (c0 > 0 && keys[c0].role === 'cycle' && keys[c0].tMs > hs) c0--; clearRealArms(keys, c0, 'cycle'); }
      if (legCyc) {
        // (one-footed hops: from the beat's start, while the free foot comes up)
        const w0 = legCyc.kind === 'hop' ? t0 : hs;
        legWin = [w0, hs + dur];
        gaitWindows.push([w0, hs + dur]);
        if (legCyc.kind === 'tap') tapHolds.push({ foot: legCyc.side === 'l' ? 'r' : 'l', win: [Math.round(w0), Math.round(hs + dur)] });
        gaitSwings.push({ win: [w0, hs + dur], swings: legCycleSwings(legCyc, dur).map((w) => ({ foot: w.foot, t0: legCyc.kind === 'hop' && w.foot !== legCyc.side ? w0 : hs + w.t0, t1: hs + w.t1 })) });
      }
    } else if (!jump) {
      // a moving hold (MOVING_HOLD): the pose drifts on a little in the direction it arrived from, and settles
      const kPrev = keys[keys.length - 2], kLand = keys[keys.length - 1];
      const mh = holdT >= MOVING_HOLD.minHoldMs && genericClip && !segPart && (opts.movingHold ?? movingHoldOn()) && kLand?.beatIndex === b && kLand.kind === 'pose' && !kLand.role && kPrev && sameJoints(kLand.joints, landed.joints) ? driftPose(kPrev.joints, landed.joints) : undefined;
      if (mh) {
        landed = { ...landed, joints: mh };
        push(t + holdT, landed, b, 'hold', 'ease_in_out');
        movingHolds.add(keys[keys.length - 1]);
      } else if (holdT > 0) push(t + holdT, landed, b, 'hold', 'linear');
    }
    // real motion (partial): the beat lasts at least the segment; its parts play the segment over the pose path
    if (segPart && segI0 >= 0) {
      if (t < t0 + seg!.durationMs) push(t0 + seg!.durationMs, landed, b, 'hold', 'linear');
      const fade = fadeMs(maxDisplacement({ ...cur, joints: cur.joints }, { joints: { ...cur.joints, ...Object.fromEntries(segPart.owned.map((j) => [j, seg!.frames[0].joints[j]])) } as JointPose, base: cur.base, lift: 0 }));
      overlaySegment(keys, segI0, seg!, segPart.owned, fade, b);
      // (a generic clip: the segment's frames get the gait's arm clearance, from the beat's start key)
      if (genericArms && realClearOn()) clearRealArms(keys, segI0);
      t = keys[keys.length - 1].tMs;
      realWindows.push({ t0, t1: t0 + seg!.durationMs, fade, joints: segPart.owned });
    }
    // 5. return to rest (script): the gesture parts relax unless the next beat keeps the same pose
    // (a carry keeps the load to its put-down: no return to rest while it is held, carry.ts)
    const cryHeld = carryInfo.get(beat.beatIndex) && carryInfo.get(beat.beatIndex)!.role !== 'put';
    if (beat.returnToRest && !(flrReach && flrWin) && !effWin && !cryHeld) {
      const retEff = segPart ? { ...segEffBefore, ...Object.fromEntries(segPart.parts.filter((p) => awayFromRest(landed.joints, restJ).some((j) => PART_JOINTS[p].includes(j))).map((p) => [p, '__segment'])) } : effective[bi];
      let ret = returnState(landed, retEff, effective[bi + 1], style ? restJ : undefined);
      // on all fours the upper body returns to the posture's rest (level back, hands down), not to standing upright
      if (ret && parts.legs.posture) ret = applyPosture(ret, { ...retEff, head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest' });
      if (ret) {
        const back: State = { joints: ret, base: targetBase, lift: 0 };
        const retEase = moveEasing(opts.ease, opts.ease === 'measured' ? easeClassOf(retEff, { ...retEff, left_arm: 'rest', right_arm: 'rest', spine: 'upright' }) : null, 'ease_in_out');
        const retMs = transitionMs(beat.tempo, maxDisplacement({ ...landed, base: targetBase }, back));
        if (pendingRise?.length) {
          // after the last jump: the upper body returns while the legs rise out of the landing bend (per frame: legs
          // from the rise, upper body on the return's easing from JUMP_RETURN_LEAD into the rise)
          const ease = keyEasing(retEase), rs = t + JUMP_RETURN_LEAD * JUMP_RISE_MS, riseEnd = pendingRise[pendingRise.length - 1].t;
          const end = Math.max(riseEnd, rs + retMs);
          const ts = [...pendingRise.map((f) => f.t), ...Array.from({ length: Math.max(0, Math.ceil((end - riseEnd) / JUMP_KEY_MS)) }, (_, k) => Math.min(end, riseEnd + (k + 1) * JUMP_KEY_MS))];
          // (a generic clip: on the anatomical path, round the shoulder's cone where the slerp's short way is out of
          // range: a landing from arms overhead went 48 deg past the shoulder raised back; HUMANOID_ARM_RANGE=0 restores it)
          const upPath = genericArms && armRangeOn() ? blendPath(landed.joints, ret, { detour: true }) : undefined;
          ts.forEach((tt, k) => {
            const last = k === ts.length - 1;
            const legsJ = pendingRise![Math.min(k, pendingRise!.length - 1)].joints;
            const ue = ease(Math.min(1, Math.max(0, (tt - rs) / retMs)));
            const j = slerpPose(landed.joints, ret, ue, UPPER_JOINTS);
            if (upPath) { const pj = upPath(ue); for (const uj of UPPER_JOINTS) j[uj] = [...pj[uj]]; }
            for (const lj of PART_JOINTS.legs) j[lj] = [...(last ? ret : legsJ)[lj]];
            push(tt, { joints: last ? ret : j, base: targetBase, lift: 0 }, b, last ? 'pose' : 'hold', 'linear', last ? 'return' : 'recover');
          });
          pendingRise = undefined;
        } else push(t + retMs, back, b, 'pose', retEase, 'return');
        landed = back;
      }
    }
    if (pendingRise) for (const f of pendingRise) push(f.t, { joints: f.joints, base: f.base, lift: 0 }, b, 'hold', 'linear', 'recover');
    {
      // a carry's staged beats (carry.ts): the hold, the pick-up (from the grasp) and the put-down (to the release)
      const ci = carryInfo.get(b);
      if (ci && (cry || ((flrReach || flrRise) && (flrReach ?? flrRise)!.hold))) carryWins.push({ role: flrRise ? 'hold' : ci.role, t0, t1: t, moveEnd, sides: loadedSides(ci.spec) });
    }
    if (lively) lvBeats.push({
      beatIndex: b, t0, moveEnd, endT: t, gaze: segPart?.parts.includes('head') || thrRelease || spn ? undefined : beat.gaze, weight: thrRelease || spn ? undefined : beat.weight, legs: snk && snkLegs ? 'crouch' : !gaitOn && (cry || flrRise?.hold || flrReach?.hold) ? '__carry' : parts.legs.name, ...(legWin ?? legWinT ? { cycle: (legWin ?? legWinT)! } : {}), head: effPoses.head, root: beat.root,
      gait: gaitOn || !!spn, airborne: !!jump, target: thrRelease ? landed.joints : targetJ, dominant: dominantOf(beat.hand), cyclicHead: !!parts.head.cycle?.length && !scanHead,
      still: STILL_RE.test(beatText), ...(scanBeat ? { scan: true, ...(/\b(?:ground|floor)\b/i.test(beatText) ? { ground: true } : {}) } : {}),
      // (a carry whose pick-up comes before any step: the stance is off from the start, fading it out under the
      // planted feet of the reach slid the front foot ~7 cm)
      ...(lvBeats.length === 0 && carryPickEarly ? { stanceOffFromStart: true } : {}),
    });
    // a staged kneel carries its legs (and how to rise) to the beats that stay kneeling
    const knlKeep = knlState ?? (cur.kneel && !knlUp && parts.legs.name === cur.legs ? cur.kneel : undefined);
    const knlCarry = knlState ? Object.fromEntries(PART_JOINTS.legs.map((j) => [j, [...landed.joints[j]]])) as Partial<JointPose> : carry;
    // (a stance step's landed legs are held by the next beats that keep its pick; any other beat ends the hold)

    if (stc && gaitOn) stanceHold = { legs: stc.legs, joints: Object.fromEntries(PART_JOINTS.legs.map((j) => [j, [...landed.joints[j]]])) as Partial<JointPose> };
    else if (stanceHold && (beat.root !== 'stay' || effective[bi].legs !== stanceHold.legs)) stanceHold = undefined;
    cur = { joints: landed.joints, base: targetBase, lift: 0, legs: jump ? (isLast ? 'stand' : 'crouch') : kick ? (cur.legs ?? 'stand') : cur.floor ? 'crouch' : flrWin || effWin ? 'stand' : parts.legs.name, ...(knlCarry && !effWin ? { carryLegs: knlCarry } : {}), ...(cur.floor ? { floor: cur.floor } : {}), ...(knlKeep && !effWin ? { kneel: knlKeep } : {}), ...(effState ? { effort: effState } : {}), ...(effWin && !effState ? { effortEnd: true } : {}), ...(snk && snkLegs ? { sneakHeel: SNEAK[snk.kind].heel } : {}) };
  });

  /**
   * A run of dancing beats on the beat grid (dance/run.ts): dense keys every 1/12 count from the step-out to the
   * ending, played raw (a real-motion window: no overlap lag, idle, style or liveliness layer on top of the grid).
   */
  function danceSegment(plan: DancePlan, run: DancePhasePlan[]): void {
    const idx = (b: number) => beats.findIndex((x) => x.beatIndex === b);
    const phases: DancePhaseInput[] = run.map((p) => {
      const i = idx(p.beatIndex);
      const bd = beats[i];
      const A0 = composePose(effective[i], warnings).joints;
      // a card interlude phase (the YMCA clap between passes): the key pose's reviewed joints over the beat's pose
      // a rhythmic clap (p.open): B is the same pose with the hands apart
      const opened = (A: JointPose) => (p.open ? { B: projectFeasible({ ...A, ...p.open } as JointPose) } : {});
      if (p.pose) { const A = projectFeasible({ ...A0, ...p.pose } as JointPose); return { plan: p, A, ...opened(A) }; }
      const A = A0;
      if (p.open) return { plan: p, A, ...opened(A) };
      let B: JointPose | undefined;
      if (bd.alternate && Object.keys(bd.alternate.poses).length) B = composePose({ ...effective[i], ...bd.alternate.poses }, warnings).joints;
      else if (p.beats.length > 1) B = composePose(effective[idx(p.beats[1])], warnings).joints;
      else if (plan.source === 'decision' && p.counts >= 2 && danceGridOn()) B = danceCarry(A, restJ);
      return { plan: p, A, ...(B ? { B } : {}) };
    });
    const closer = danceCloser.get(run[0].beatIndex);
    const lastB = closer ?? run[run.length - 1].beats[run[run.length - 1].beats.length - 1];
    const lastBeat = beats[idx(lastB)];
    const res = danceRun(
      { plan, phases, from: cur.joints, rest: restJ, returnToRest: !!lastBeat.returnToRest || !!plan.endRest, ...(closer !== undefined ? { closer } : {}) },
      { blend: (a, b, u) => anatomicalBlend(a, b, u), entryPhase: circleEntryPhase, raiseNeeded: circleRaiseNeeded, intrusion: armIntrusion },
      (j) => fk(j, { x: 0, y: 0, z: 0, yaw: 0 }) as unknown as Record<string, number[]>,
    );
    const t0 = t;
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      const tMs = t0 + (k.tc + res.entryCounts) * plan.countMs;
      last = { joints: k.joints, base: at(k.offset), lift: 0 };
      push(tMs, last, k.beatIndex, k.onCount ? 'pose' : 'hold', 'linear', 'dance');
    }
    transitions.push(Math.round(plan.countMs));
    danceGrids.push({ bpm: plan.bpm, countMs: Math.round(plan.countMs * 1000) / 1000, t0Ms: Math.round(t0 + res.entryCounts * plan.countMs), entryCounts: res.entryCounts, counts: res.bodyCounts, endCounts: res.endCounts, phaseStarts: res.phaseStarts, beats: run.flatMap((p) => p.beats), phaseBeats: run.map((p) => p.label ?? p.beatIndex), ...(run.some((p) => p.key) ? { phaseKeys: run.map((p) => p.key ?? '') } : {}), footwork: plan.footwork.pattern, source: plan.source, ...(closer !== undefined ? { closer } : {}) });
    // a clip that opens with the dance is raw from its first frame (no layered stance to cross-fade the feet from)
    const opening = keys.every((k) => k.beatIndex < 0 || k.role === 'dance');
    realWindows.push({ t0: opening ? 0 : t0, t1: t, fade: DANCE_FADE_MS, joints: 'all' });
    danceWindows.push([opening ? 0 : t0, t]);
    for (const c of [...res.circles, ...res.contacts]) cycleLimbs.push([c.side, t0 + (c.c0 + res.entryCounts) * plan.countMs, t0 + (c.c1 + res.entryCounts) * plan.countMs]);
    // footwork events of the body counts: accented events pop at full strength, the others softer
    const toks = parseFootwork(plan.footwork.pattern);
    const U = plan.footwork.unit > 0 ? plan.footwork.unit : 1;
    for (let e = 0; e * U < res.bodyCounts - 1e-9; e++) {
      const tok = toks[e % toks.length];
      if (!tok.side) continue;
      accents.push([Math.round(t0 + (e * U + res.entryCounts) * plan.countMs), (tok.accent ? 1 : 0.45) * plan.scale]);
    }
    gaitWindows.push([t0, t]);
    for (const b of new Set([...run.flatMap((p) => p.beats), ...(closer !== undefined ? [closer] : [])])) {
      const i = idx(b);
      if (lively) lvBeats.push({ beatIndex: b, t0, moveEnd: t0 + res.entryCounts * plan.countMs, endT: t, legs: '__dance', head: '__dance', root: 'stay', gait: true, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, legs: effective[idx(lastB)].legs };
  }

  /**
   * The robot run (robot.ts): its routine's keys played raw (a real-motion window: no lag, idle, style or liveliness
   * layer; no dance window, so no secondary springs or accents): the hits snap and the holds are dead still.
   */
  function robotSegment(run: NonNullable<typeof robotRun>): void {
    // the run's seed with the prompt: "do the robot" and "robot dance" on one seed are different routines
    const seed = ((decision.lively?.seed ?? 0) ^ parseInt(hashString(decision.prompt ?? '').slice(0, 8), 16)) >>> 0;
    const moving = run.beats.map((b) => !!beats.find((x) => x.beatIndex === b)?.root.startsWith('step_'));
    const res = robotRoutine({ kind: run.kind, beats: run.beats, words: run.words, moving, seed, from: cur.joints, rest: libRest });
    const t0 = t;
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.offset), lift: 0 };
      push(t0 + k.tMs, last, k.beatIndex, k.hit ? 'pose' : 'hold', 'linear', 'dance');
    }
    transitions.push(Math.round(res.countMs));
    // no dance grid: the critic's dance edits (footwork, cycle counts, card poses) do not apply to the routine
    const opening = keys.every((k) => k.beatIndex < 0 || k.role === 'dance');
    realWindows.push({ t0: opening ? 0 : t0, t1: t, fade: DANCE_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const b of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === b);
      if (lively && i >= 0) lvBeats.push({ beatIndex: b, t0, moveEnd: t0 + res.t0Ms, endT: t, legs: '__dance', head: '__dance', root: 'stay', gait: true, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, legs: 'stand' };
  }

  /**
   * The chair run (chair.ts): the sit-down, the seated beats and the stand-up solved per frame on an implied seat,
   * played raw (a real-motion window: the layers' stance / weight shift would lift the pelvis off the seat).
   */
  function chairSegment(run: ChairRun): void {
    const beatUpper = new Map<number, { left_arm?: Partial<JointPose>; right_arm?: Partial<JointPose>; head?: Partial<JointPose>; spine?: string }>();
    for (const cb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === cb.beatIndex);
      if (i < 0 || cb.role !== 'seated') continue;
      const e = effective[i];
      const J = composePose(e, warnings).joints;
      const pick = (names: JointName[]) => Object.fromEntries(names.map((n) => [n, [...J[n]]])) as Partial<JointPose>;
      // a seated beat's own gesture (not the balance reach / swing picks of a lowering body, not a cycle)
      const gesture = (part: 'left_arm' | 'right_arm', n: string) => n !== 'rest' && !CHAIR_NOT_GESTURE.has(n) && !getPose(part, n)?.cycle?.length;
      beatUpper.set(cb.beatIndex, {
        ...(gesture('left_arm', e.left_arm) ? { left_arm: pick(['l_shoulder', 'l_elbow', 'l_wrist']) } : {}),
        ...(gesture('right_arm', e.right_arm) ? { right_arm: pick(['r_shoulder', 'r_elbow', 'r_wrist']) } : {}),
        ...(e.head !== 'neutral' && !getPose('head', e.head)?.cycle?.length ? { head: pick(['neck', 'head']) } : {}),
        spine: e.spine,
      });
    }
    const res = chairRoutine({ run, from: cur.joints, rest: restJ, beatUpper, seed: decision.lively?.seed ?? 0 });
    const t0 = t;
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.offset), lift: 0 };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    const sb = at({ x: res.seat.x, z: res.seat.z });
    seats.push({ kind: res.seat.kind, x: r3(sb.x), z: r3(sb.z), yaw: r3(base0.yaw), h: res.seat.h, t0: 0, t1: -1 });
    transitions.push(Math.round(CHAIR_TRANSITION_MS));
    realWindows.push({ t0, t1: res.endsSeated ? t + 1e6 : t, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const cb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === cb.beatIndex);
      const w = res.beatMs.get(cb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: cb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = res.endsSeated ? { joints: last.joints, base: last.base, lift: 0, legs: 'sit' } : { joints: last.joints, base: last.base, lift: 0, legs: 'stand' };
  }

  /**
   * The fall run (fall.ts): the balance loss, the fall, the floor and the get-up solved per frame on the body's own
   * surface, played raw (a real-motion window: the layers' stance / weight shift / grounding would undo it). A run that
   * starts on the floor ("get up off the floor") replaces the clip's opening rest keys.
   */
  function fallSegment(run: FallRun): void {
    if (run.startsDown) { keys.length = 0; t = 0; }
    // (a lying run, HUMANOID_LIE_BUDGET: fitted to the clip's 15 s, less the beats after it at their own times)
    let maxMs: number | undefined;
    if (run.lie && lieBudgetOn()) {
      const lastB = run.beats[run.beats.length - 1].beatIndex;
      const after = beats.filter((b) => b.beatIndex > lastB).reduce((a, b) => a + (b.timing?.moveMs ?? 900) + (b.timing?.holdMs ?? 400), 0);
      maxMs = PLAY_SPEED.maxMs - LIE_BUDGET_MARGIN_MS - t - after;
    }
    const res = fallRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0, ...(maxMs !== undefined ? { maxMs } : {}) });
    const t0 = t;
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      if (run.startsDown && k.tMs === 0) { keys.length = 0; t = -1; }
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    const floor = res.floorMs.map(([a, b]) => [t0 + a, t0 + b] as [number, number]);
    const end = res.endsDown ? t + 1e6 : t;
    for (const w of res.fallMs) falls.push({ t0: t0 + w[0], t1: t0 + w[1], floor, end });
    if (!res.fallMs.length) falls.push({ t0: run.startsDown ? 0 : t0, t1: run.startsDown ? 0 : t0, floor, end });
    transitions.push(600);
    realWindows.push({ t0: run.startsDown ? -100 : t0, t1: res.endsDown ? t + 1e6 : t, fade: run.startsDown ? 1 : CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const fb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === fb.beatIndex);
      const w = res.beatMs.get(fb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: fb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = res.endsDown ? { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: 'sit' } : { joints: last.joints, base: last.base, lift: 0, legs: 'stand' };
  }

  /**
   * The acro run (acro.ts): the move solved per frame on the body's own surface / planted hands, played raw (a
   * real-motion window: the layers' stance / grounding would undo the inversion).
   */
  function acroSegment(run: AcroRun): void {
    const res = acroRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const t0 = t;
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    acros.push({ kind: run.kind, t0: t0 + res.win[0], t1: res.endsDown ? t + 1e6 : t0 + res.win[1], dyn: res.dyn.map(([a, b]) => [t0 + a, t0 + b] as [number, number]) });
    transitions.push(600);
    realWindows.push({ t0, t1: res.endsDown ? t + 1e6 : t, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const ab of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === ab.beatIndex);
      const w = res.beatMs.get(ab.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: ab.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = res.endsDown ? { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: 'sit' } : { joints: last.joints, base: last.base, lift: 0, legs: 'stand' };
  }

  /**
   * The stair / ladder run (stairs.ts): the feet put on the treads (rungs), the body rising (lowering) a riser per step,
   * solved per frame and played raw to the clip's end (a real-motion window: the layers' grounding would put the feet
   * back on the floor; the root carries its own height). A descent starts on the top landing (the opening rest keys
   * are replaced).
   */
  function stairSegment(run: StairRun): void {
    if (run.startsTop) { keys.length = 0; t = -1; }
    const res = stairRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const t0 = Math.max(0, t);
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.offset), lift: 0, y: k.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    const o = at(res.geom.origin);
    seats.push({ kind: run.kind === 'ladder' ? 'ladder' : 'stairs', x: r3(o.x), z: r3(o.z), yaw: r3(base0.yaw + res.geom.origin.yaw), h: r3(run.kind === 'ladder' ? 0 : run.n * 0.17), t0: 0, t1: -1, n: run.kind === 'ladder' ? run.n + 5 : run.n, ...(run.kind === 'down' ? { rail: -1 } : {}) });
    transitions.push(600);
    realWindows.push({ t0: run.startsTop ? -100 : t0, t1: t + 1e6, fade: run.startsTop ? 1 : CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const sb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === sb.beatIndex);
      const w = res.beatMs.get(sb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: sb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: 'stand' };
  }

  /**
   * The hand-look run (handlook.ts): the hand(s) solved up in front of the eyes, the head aimed at the held thing, the
   * glances / sigh / foot tap, per frame, played raw (a real-motion window: the lively gaze and idle layers would take
   * the head off the hand). The eyes are put on the thing at sampling time (clip.gaze).
   */
  function handLookSegment(run: HandLookRun): void {
    const res = handLookRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const t0 = t;
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: cur.base, lift: 0 };
      const n0 = keys.length;
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
      if (k.shoulders && keys.length > n0) keys[keys.length - 1].shoulders = k.shoulders;
    }
    // a run that ends with the thing still up (a phone, a book) plays raw to the clip's end
    const lastBeat = run.beats[run.beats.length - 1].beatIndex;
    const toEnd = res.upMs[1] < 0 && lastBeat === beats[beats.length - 1].beatIndex;
    transitions.push(600);
    realWindows.push({ t0, t1: toEnd ? t + 1e6 : t, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    gazeWins.push({ kind: run.spec.kind, side: run.spec.side, t0: Math.round(t0 + res.runMs[0]), t1: Math.round(toEnd ? t + 1e6 : t0 + res.runMs[1]), off: true });
    for (const [a, b] of res.gazeMs) gazeWins.push({ kind: run.spec.kind, side: run.spec.side, t0: Math.round(t0 + a), t1: toEnd && b >= res.durationMs ? Math.round(t + 1e6) : Math.round(t0 + b) });
    if (run.spec.kind === 'phone' || run.spec.kind === 'book') {
      const [u0, u1] = res.upMs;
      // (the book shows once the hands are on it: half way up, until half way down)
      const bk = run.spec.kind === 'book' ? 350 : 0;
      lookHeld.push({ object: run.spec.kind, kind: run.spec.kind === 'phone' ? 'palm' : 'open', side: run.spec.side, t0: Math.round(t0 + u0 + bk), t1: u1 < 0 ? -1 : Math.round(t0 + u1 - bk) });
    }
    for (const lb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === lb.beatIndex);
      const w = res.beatMs.get(lb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: lb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, legs: 'stand' };
  }

  /**
   * The clap run (clap.ts): the palms solved onto the contact point per frame at the style's rate, the trunk, head and
   * knee bounce of the style, played raw (a real-motion window: the lively arm / idle layers would pull the palms
   * apart at the contacts).
   */
  function clapSegment(run: ClapRun): void {
    const res = clapRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const t0 = t;
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: cur.base, lift: 0 };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    transitions.push(600);
    realWindows.push({ t0, t1: t, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const cb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === cb.beatIndex);
      const w = res.beatMs.get(cb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: cb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, legs: 'stand' };
  }

  /**
   * The boxing run (box.ts): the stance, the guard, the bounce and the punches solved per frame, played raw (a
   * real-motion window: the lively arm / idle layers would pull the fists off the guard and slow the snap). A run that
   * ends the clip stays in the guard to the end; otherwise it lowers the fists and steps back to a standing stance.
   */
  function boxSegment(run: BoxRun): void {
    const lastBeat = run.beats[run.beats.length - 1].beatIndex;
    const endsClip = lastBeat === beats[beats.length - 1].beatIndex;
    const res = boxRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0, endDown: !endsClip || run.beats.some((b) => b.role === 'drop') });
    const t0 = t;
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: cur.base, lift: 0 };
      const n0 = keys.length;
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
      if (k.shoulders && keys.length > n0) keys[keys.length - 1].shoulders = k.shoulders;
    }
    transitions.push(600);
    realWindows.push({ t0, t1: res.endsUp ? t + 1e6 : t, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const bb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === bb.beatIndex);
      const w = res.beatMs.get(bb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: bb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, legs: 'stand' };
  }

  /**
   * The instrument run (instrument.ts): standing (guitar, air guitar, violin, trumpet) the hands solved onto the
   * instrument's frame on the body per frame; seated (drums, piano) the chair routine's sit on a stool / bench with the
   * play laid over its seated window (the sticks on the kit, the hands on the keys). Played raw (a real-motion window:
   * the lively arm / idle layers would pull the hands off the instrument). The props are drawn on the same frames.
   */
  function instrumentSegment(run: InstrumentRun): void {
    const lastBeat = run.beats[run.beats.length - 1].beatIndex;
    const endsClip = lastBeat === beats[beats.length - 1].beatIndex;
    // a seated run that opens the clip starts seated at the kit / the keyboard (its opening rest keys are replaced)
    const startSeated = run.seated && run.beats[0].beatIndex === beats[0].beatIndex;
    if (startSeated) { keys.length = 0; t = -1; }
    const t0 = Math.max(0, t);
    const base0 = cur.base;
    let last: State = cur;
    let endsUp: boolean;
    let beatMs: Map<number, [number, number]>;
    let heldOut: ClipHeld[];
    if (run.seated) {
      const cr = chairRunOfInstrument(run);
      const res0 = chairRoutine({ run: cr, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
      const res = seatedPlay({ run, chair: res0, rest: restJ, seed: decision.lively?.seed ?? 0, startSeated });
      const r = (base0.yaw * Math.PI) / 180;
      const at = (o: { x: number; z: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw });
      for (const k of res.keys) {
        last = { joints: k.joints, base: at(k.offset), lift: 0 };
        push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
      }
      const sb = at({ x: res0.seat.x, z: res0.seat.z });
      seats.push({ kind: run.spec.kind === 'drums' ? 'drums' : 'piano', x: r3(sb.x), z: r3(sb.z), yaw: r3(base0.yaw), h: res0.seat.h, t0: 0, t1: -1 });
      transitions.push(Math.round(CHAIR_TRANSITION_MS));
      endsUp = res0.endsSeated;
      beatMs = res.beatMs;
      heldOut = res.held;
    } else {
      const res = instrumentRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0, endDown: !endsClip || run.beats.some((b) => b.role === 'drop') });
      for (const k of res.keys) {
        last = { joints: k.joints, base: cur.base, lift: 0 };
        const n0 = keys.length;
        push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
        if (k.shoulders && keys.length > n0) keys[keys.length - 1].shoulders = k.shoulders;
      }
      transitions.push(600);
      endsUp = res.endsUp;
      beatMs = res.beatMs;
      heldOut = res.held;
    }
    for (const h of heldOut) instHeld.push({ ...h, t0: Math.round(t0 + h.t0), t1: h.t1 < 0 ? -1 : Math.round(t0 + h.t1) });
    realWindows.push({ t0: startSeated ? -100 : t0, t1: endsUp ? t + 1e6 : t, fade: startSeated ? 1 : CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const ib of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === ib.beatIndex);
      const w = beatMs.get(ib.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: ib.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(run.seated && lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = run.seated && endsUp ? { joints: last.joints, base: last.base, lift: 0, legs: 'sit' } : { joints: last.joints, base: last.base, lift: 0, legs: 'stand' };
  }

  /**
   * The tool run (tool.ts): both palms solved onto the tool's shaft (the head on the floor / in the ground / on the
   * wall) or the oar handles per frame, the stance, trunk, steps and gaze of the work, played raw (a real-motion
   * window: the lively arm / idle layers would pull the hands off the shaft). Rowing opens the clip seated in the boat
   * (its opening rest keys are replaced). The props (the tool, the oars, the boat, the wall and its paint, the pile)
   * are drawn on the same frames.
   */
  function toolSegment(run: ToolRun): void {
    const lastBeat = run.beats[run.beats.length - 1].beatIndex;
    const endsClip = lastBeat === beats[beats.length - 1].beatIndex;
    if (run.seated) { keys.length = 0; t = -1; }
    const t0 = Math.max(0, t);
    const base0 = cur.base;
    const res = toolRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0, endDown: !endsClip || run.beats.some((b) => b.role === 'drop') });
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.offset), lift: 0 };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    for (const sp of res.seats) {
      const o = at(sp);
      seats.push({ kind: sp.kind, x: r3(o.x), z: r3(o.z), yaw: r3(base0.yaw + sp.yaw), h: sp.h, t0: sp.t0 <= 0 ? 0 : Math.round(t0 + sp.t0), t1: sp.t1 < 0 ? -1 : Math.round(t0 + sp.t1), ...(sp.w !== undefined ? { w: sp.w } : {}), ...(sp.lo !== undefined ? { lo: sp.lo } : {}) });
    }
    for (const h of res.held) toolHeld.push({ ...h, object: h.object as ClipHeld['object'], kind: h.kind as ClipHeld['kind'], t0: Math.round(t0 + h.t0), t1: h.t1 < 0 ? -1 : Math.round(t0 + h.t1) });
    transitions.push(600);
    realWindows.push({ t0: run.seated ? -100 : t0, t1: res.endsUp ? t + 1e6 : t, fade: run.seated ? 1 : CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const tb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === tb.beatIndex);
      const w = res.beatMs.get(tb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: tb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = run.seated ? { joints: last.joints, base: last.base, lift: 0, legs: 'sit' } : { joints: last.joints, base: last.base, lift: 0, legs: 'stand' };
  }

  /**
   * The swim run (swim.ts): the whole clip in the water, solved per frame and played raw (a real-motion window: the
   * layers' grounding / stance / idle would stand the swimmer up). The clip starts in the water (its opening rest keys
   * are replaced); the pool is drawn round the swim with its waterline where the body floats.
   */
  function swimSegment(run: SwimRun): void {
    keys.length = 0; t = -1;
    const t0 = 0;
    const base0 = cur.base;
    const res = swimRoutine({ run, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    const sp = res.seat, o = at({ x: sp.x, z: sp.z, yaw: 0 });
    seats.push({ kind: sp.kind, x: r3(o.x), z: r3(o.z), yaw: r3(base0.yaw + sp.yaw), h: sp.h, t0: 0, t1: -1, w: sp.w, len: sp.len });
    swims.push({ kind: run.spec.stroke, t0: 0, t1: t + 1e6, water: res.water });
    transitions.push(600);
    realWindows.push({ t0: -100, t1: t + 1e6, fade: 1, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const sb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === sb.beatIndex);
      const w = res.beatMs.get(sb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: sb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: 'stand' };
  }

  /**
   * The grooming run (groom.ts): the body (lean, head tilt / pitch) per frame, the hands solved onto targets in that
   * frame's head / chest frame (the bristles on the teeth, the comb in the hair, the palms together / on the face, the
   * fingertips on the scalp, the hat's brim), played raw (a real-motion window: the lively arm / gaze / idle layers would
   * take the hands off the head). The toothbrush / comb / hairbrush / hat are drawn from the sampled pose (clip.held).
   */
  function groomSegment(run: GroomRun): void {
    const res = groomRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const t0 = t;
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: cur.base, lift: 0 };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    const lastBeat = run.beats[run.beats.length - 1].beatIndex;
    const toEnd = lastBeat === beats[beats.length - 1].beatIndex;
    transitions.push(600);
    realWindows.push({ t0, t1: toEnd ? t + 1e6 : t, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    grooms.push({ kind: run.spec.kind, side: run.spec.side, t0: Math.round(t0), t1: Math.round(t) });
    for (const h of res.held) groomHeld.push({ object: h.object as ClipHeld['object'], kind: h.kind as ClipHeld['kind'], side: h.side, t0: Math.round(t0 + h.t0), t1: h.t1 < 0 ? -1 : Math.round(t0 + h.t1) });
    for (const gb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === gb.beatIndex);
      const w = res.beatMs.get(gb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: gb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, legs: 'stand' };
  }

  /**
   * The hop run (hop.ts): the whole clip from standing, solved per frame (the foot contacts, the flights' ballistic
   * pelvis, the free leg, the arms) and played raw (a real-motion window: the layers' grounding / stance would put the
   * stance foot back on the floor in a flight). The hopscotch grid is drawn on the floor.
   */
  function hopSegment(run: HopRun): void {
    const t0 = t;
    const base0 = cur.base;
    const res = hopRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    if (res.seat) {
      const o = at({ x: res.seat.x, z: res.seat.z, yaw: 0 });
      seats.push({ kind: res.seat.kind, x: r3(o.x), z: r3(o.z), yaw: r3(base0.yaw + res.seat.yaw), h: 0, t0: 0, t1: -1 });
    }
    hops.push({ kind: run.spec.kind, t0, t1: t0 + res.durationMs, air: res.air.map(([a, b]) => [Math.round(t0 + a), Math.round(t0 + b)] as [number, number]), dyn: run.spec.kind !== 'balance' });
    transitions.push(600);
    realWindows.push({ t0, t1: t + 1e6, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const hb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === hb.beatIndex);
      const w = res.beatMs.get(hb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: hb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, legs: 'stand' };
  }

  /**
   * The ball run (ball.ts): the whole clip from standing, solved per frame (the stance, the hands on the ball, the head on
   * what the eyes follow, the kick's legs) and played raw (a real-motion window: the lively layers would take the hands
   * off the ball). The ball is drawn on its path (clip.held 'ball', world), a hoop for a shot (clip.seats).
   */
  function ballSegment(run: BallRun): void {
    const t0 = t;
    const base0 = cur.base;
    const res = ballRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    if (res.hoop) {
      const o = at({ x: res.hoop.x, z: res.hoop.z, yaw: 0 });
      seats.push({ kind: 'hoop', x: r3(o.x), z: r3(o.z), yaw: r3(base0.yaw), h: res.hoop.h, t0: 0, t1: -1 });
    }
    const path = res.path.map(([tm, x, y, z]) => { const o = at({ x, z, yaw: 0 }); return [Math.round(t0 + tm), r3(o.x), y, r3(o.z)] as [number, number, number, number]; });
    ballHeld.push({ object: 'ball', kind: 'ball', side: run.spec.side, t0: res.shownFrom < 0 ? 0 : Math.round(t0 + res.shownFrom), t1: -1, ball: { type: res.ball, r: res.r, path } });
    const sh = (x: number) => Math.round(t0 + x);
    balls.push({ kind: run.spec.kind, t0: Math.round(t0), t1: Math.round(t0 + res.durationMs), air: [], dyn: res.dyn, r: res.r, contacts: res.contacts.map(([a, b, w]) => [sh(a), sh(b), w] as [number, number, string]), bounces: res.bounces.map(sh), events: { ...(res.events.release !== undefined ? { release: sh(res.events.release) } : {}), ...(res.events.kick !== undefined ? { kick: sh(res.events.kick) } : {}), ...(res.events.hoop !== undefined ? { hoop: sh(res.events.hoop) } : {}), ...(res.events.catch ? { catch: { t: sh(res.events.catch.t), at: (() => { const o = at({ x: res.events.catch!.at[0], z: res.events.catch!.at[2], yaw: 0 }); return [r3(o.x), res.events.catch!.at[1], r3(o.z)] as [number, number, number]; })() } } : {}) } });
    transitions.push(600);
    realWindows.push({ t0, t1: t + 1e6, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const hb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === hb.beatIndex);
      const w = res.beatMs.get(hb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: hb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, legs: 'stand' };
  }

  /**
   * The greeting run (greet.ts): the whole clip from standing, solved per frame (the steps in and out, the hand on the
   * implied partner's hand / both arms round their torso, the head aimed at their face) and played raw (a real-motion
   * window). The eyes are on the partner's face (clip.gaze, a world point); clip.greet carries the partner for the judge
   * and the metrics.
   */
  function greetSegment(run: GreetRun): void {
    const t0 = t;
    const base0 = cur.base;
    const res = greetRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    const atP = (p: [number, number, number]): [number, number, number] => { const o = at({ x: p[0], z: p[2], yaw: 0 }); return [r3(o.x), p[1], r3(o.z)]; };
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    const face = atP(res.face);
    for (const [a, b] of res.gazeMs) gazeWins.push({ kind: 'greet', side: run.spec.side, t0: Math.round(t0 + a), t1: Math.round(t0 + b), pt: face });
    const sh = (x: number) => Math.round(t0 + x);
    const tor = res.torso ? (() => { const o = at({ x: res.torso!.x, z: res.torso!.z, yaw: 0 }); return { ...res.torso!, x: r3(o.x), z: r3(o.z), yaw: r3(base0.yaw) }; })() : undefined;
    greets.push({ kind: run.spec.kind, side: run.spec.side, t0: Math.round(t0), t1: Math.round(t0 + res.durationMs), air: [], dyn: true, face, ...(res.meet ? { meet: atP(res.meet) } : {}), ...(tor ? { torso: tor } : {}), events: { contact: sh(res.events.contact), release: sh(res.events.release), pumps: res.events.pumps.map(sh), pats: res.events.pats.map(sh) }, ...(run.spec.firm ? { firm: true } : {}), ...(run.spec.twoHand ? { twoHand: true } : {}), ...(run.spec.bow ? { bow: true } : {}) });
    transitions.push(600);
    realWindows.push({ t0, t1: t + 1e6, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const gb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === gb.beatIndex);
      const w = res.beatMs.get(gb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: gb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, legs: 'stand' };
  }

  /**
   * The march run (march.ts, docs/marchpray.md): the whole clip from standing, solved per frame (to attention with a
   * stamp, a salute, the paces forward or in place with the arms swinging opposite to the legs, the halt) and played
   * raw (a real-motion window). The eyes are front (clip.gaze, a world point far ahead); clip.march carries the window
   * (the judge's moving support), the paces and the stamps.
   */
  function marchSegment(run: MarchRun): void {
    const t0 = t;
    const base0 = cur.base;
    const res = marchRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    const sh = (x: number) => Math.round(t0 + x);
    const ahead = at({ x: 0, z: 40, yaw: 0 });
    gazeWins.push({ kind: 'march', side: 'r', t0: Math.round(t0 + 300), t1: Math.round(t0 + res.durationMs), pt: [r3(ahead.x), 1.62, r3(ahead.z)] });
    const ev = res.events;
    marches.push({ kind: run.spec.kind, t0: Math.round(t0), t1: Math.round(t0 + res.durationMs), air: [], dyn: true, ...(run.spec.inPlace ? { inPlace: true } : {}), ...(run.spec.salute ? { salute: true } : {}), ...(run.spec.goose ? { goose: true } : {}), paceMs: res.paceMs, paces: res.paces, events: { stamps: ev.stamps.map(sh), strikes: ev.strikes.map(([a, f]) => [sh(a), f] as [number, 'l' | 'r']), ...(ev.salute ? { salute: [sh(ev.salute[0]), sh(ev.salute[1])] as [number, number] } : {}), ...(ev.march ? { march: [sh(ev.march[0]), sh(ev.march[1])] as [number, number] } : {}), ...(ev.halt !== undefined ? { halt: sh(ev.halt) } : {}) } });
    transitions.push(600);
    realWindows.push({ t0, t1: t + 1e6, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const gb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === gb.beatIndex);
      const w = res.beatMs.get(gb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: gb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, legs: 'stand' };
  }

  /**
   * The prayer run (pray.ts, docs/marchpray.md): the whole clip solved per frame (the palms brought together and pressed
   * at the sternum, the head bowed, a slow breath; for a kneel, a step back onto one knee and then both, the shins on the
   * floor) and played raw (a real-motion window). The eyes are down (clip.gaze, a world point before the knees);
   * clip.pray carries the window (on the knees: the judge's floor support, as a gym run's) and the press.
   */
  function praySegment(run: PrayRun): void {
    const t0 = t;
    const base0 = cur.base;
    const res = prayRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    const sh = (x: number) => Math.round(t0 + x);
    const w2 = (x: [number, number]) => [sh(x[0]), sh(x[1])] as [number, number];
    const down = at({ x: res.look[0], z: res.look[2], yaw: 0 });
    for (const [a, b] of res.gazeMs) gazeWins.push({ kind: 'pray', side: 'r', t0: sh(a), t1: sh(b), pt: [r3(down.x), res.look[1], r3(down.z)] });
    prays.push({ kind: run.spec.kneel ? 'kneel' : 'stand', t0: Math.round(t0), t1: Math.round(t0 + res.durationMs), air: [], floor: res.floorMs.map(w2), dyn: res.dynMs.map(w2), press: w2(res.pressMs), ...(run.spec.bow ? { bow: true } : {}) });
    transitions.push(600);
    realWindows.push({ t0, t1: t + 1e6, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const gb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === gb.beatIndex);
      const w = res.beatMs.get(gb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: gb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: 'stand' };
  }

  /**
   * The gym run (gym.ts): the whole clip solved per frame (down to the floor and back up, the reps; the lifts with the
   * dumbbells / barbell in the hands) and played raw (a real-motion window: the layers' grounding / stance / idle would
   * stand the body up off the floor). A bench press starts lying on the bench (its opening rest keys are replaced).
   * clip.gym carries the floor / bench windows (no grounding, sliding or balance check), the flights and the reps.
   */
  function gymSegment(run: GymRun): void {
    const res = gymRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    if (res.startsDown) { keys.length = 0; t = -1; }
    const t0 = res.startsDown ? 0 : t;
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    if (res.seat) {
      const o = at({ x: res.seat.x, z: res.seat.z, yaw: 0 });
      seats.push({ kind: res.seat.kind, x: r3(o.x), z: r3(o.z), yaw: r3(base0.yaw + res.seat.yaw), h: res.seat.h, t0: 0, t1: -1 });
    }
    const sh = (x: number) => Math.round(t0 + x);
    for (const h of res.held) gymHeld.push({ object: h.object, kind: h.kind, side: h.side, t0: sh(h.t0), t1: h.t1 < 0 ? -1 : sh(h.t1), ...(h.racked ? { racked: true } : {}) });
    gyms.push({ kind: run.spec.kind, t0: Math.round(t0), t1: Math.round(t0 + res.durationMs), floor: res.floor.map(([a, b]) => [sh(a), sh(b)] as [number, number]), air: res.air.map(([a, b]) => [sh(a), sh(b)] as [number, number]), reps: res.reps.map((x) => ({ t0: sh(x.t0), mid: sh(x.mid), t1: sh(x.t1), ...(x.side ? { side: x.side } : {}) })), ...(run.spec.count ? { count: run.spec.count } : {}), ...(res.bar ? { bar: (() => { const o = at({ x: res.bar!.x, z: res.bar!.z, yaw: 0 }); return { x: r3(o.x), z: r3(o.z) }; })() } : {}), ...(res.load ? { load: { t0: sh(res.load.t0), t1: sh(res.load.t1), ratio: res.load.ratio } } : {}), ...(res.dyn.length ? { dyn: res.dyn.map(([a, b]) => [sh(a), sh(b)] as [number, number]) } : {}) });
    transitions.push(600);
    realWindows.push({ t0: res.startsDown ? -100 : t0, t1: t + 1e6, fade: res.startsDown ? 1 : CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const gb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === gb.beatIndex);
      const w = res.beatMs.get(gb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: gb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: 'stand' };
  }

  /**
   * The swing run (swing.ts): the whole clip solved per frame (the stance, the steps and the rear foot's pivot, the
   * hips -> trunk -> arms sweep, the hands on the bat / club / racket / disc) and played raw (a real-motion window); the
   * implement is drawn in its butt hand, the ball (disc) on its path (clip.held).
   */
  function swingSegment(run: SwingRun): void {
    const res = swingRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    // (on skates the clip starts on the blades: its opening rest keys are replaced, as a ride's: boardSegment)
    if (res.skates) { keys.length = 0; t = -1; }
    const t0 = Math.max(0, t);
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    const sh = (x: number) => Math.round(t0 + x);
    const r3w = (x: number) => Math.round(x * 1000) / 1000 + 0;
    for (const h of res.held) {
      const ball = h.ball ? { type: h.ball.type, r: h.ball.r, path: h.ball.path.map(([tt, x, y, z]) => { const o = at({ x, z, yaw: 0 }); return [sh(tt), r3w(o.x), y, r3w(o.z)] as [number, number, number, number]; }) } : undefined;
      swingHeld.push({ object: h.object as ClipHeld['object'], kind: h.kind as ClipHeld['kind'], side: h.side, t0: sh(h.t0), t1: h.t1 < 0 ? -1 : sh(h.t1), ...(ball ? { ball } : {}) });
    }
    const w = (a: [number, number][]) => a.map(([x, y]) => [sh(x), sh(y)] as [number, number]);
    swings.push({ kind: run.spec.kind, side: run.spec.side, t0: Math.round(t0), t1: Math.round(t0 + res.durationMs), air: w(res.air), dyn: true, fast: w(res.fast), strokes: res.strokes.map((x) => ({ kind: x.kind, t: sh(x.t), t0: sh(x.t0), t1: sh(x.t1) })), ...(res.implement ? { implement: { object: res.implement.object, side: res.implement.side, grips: res.implement.grips.map(([a, b, g]) => [sh(a), sh(b), g] as [number, number, number]) } } : {}), ...(res.limits ? { limits: res.limits } : {}) });
    // the sport's scenery (sport.ts: a volleyball net, a cricket pitch, a hockey goal) and the skates on a rink: a ride's
    // 'iceskates' seat (props.ts rideScenery / rideSeatPose) and its window (the judge's ice: the blade's height)
    for (const sc of res.scenery ?? []) {
      const o = at({ x: sc.x, z: sc.z, yaw: sc.yaw });
      seats.push({ kind: sc.kind, x: r3(o.x), z: r3(o.z), yaw: r3(o.yaw), h: 0, t0: 0, t1: -1 });
    }
    if (res.skates) {
      const paths = rideWorldPaths('iceskate', res.skates.paths, at, sh);
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const p of paths) for (const q of p) { x0 = Math.min(x0, q[1]); z0 = Math.min(z0, q[2]); x1 = Math.max(x1, q[1]); z1 = Math.max(z1, q[2]); }
      seats.push({ kind: 'iceskates', x: 0, z: 0, yaw: 0, h: 0, t0: 0, t1: -1, board: { kind: 'iceskate', paths, area: [r3(x0 - 14), r3(z0 - 3), r3(x1 + 14), r3(z1 + 3)] } });
      boards.push({ kind: 'iceskate', t0: 0, t1: Math.round(t0 + res.durationMs) + 100000, air: w(res.air), dyn: [[0, Math.round(t0 + res.durationMs) + 100000]] });
    }
    transitions.push(600);
    realWindows.push({ t0, t1: t + 1e6, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const gb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === gb.beatIndex);
      const bw = res.beatMs.get(gb.beatIndex);
      if (lively && i >= 0 && bw) lvBeats.push({ beatIndex: gb.beatIndex, t0: t0 + bw[0], moveEnd: t0 + bw[0], endT: t0 + bw[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: 'stand' };
  }

  /**
   * The door run (door.ts): the whole clip solved per frame (the approach, the hand on the handle while the leaf turns,
   * the steps through the doorway, a knock, a turn to close it behind, a key in the lock) and played raw (a real-motion
   * window); the door is a seat prop (the frame, the leaf turning on its hinges, the handle pressed), a key in the hand.
   */
  function doorSegment(run: DoorRun): void {
    const res = doorRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const t0 = t;
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    const sh = (x: number) => Math.round(t0 + x);
    const dc = at({ x: 0, z: res.geo.z, yaw: 0 });
    seats.push({ kind: 'door', x: r3(dc.x), z: r3(dc.z), yaw: r3(base0.yaw), h: 2.03, t0: 0, t1: -1, door: { hinge: res.geo.hs, handle: res.geo.handle, path: res.angle.map(([a, b]) => [sh(a), b] as [number, number]), press: res.press.map(([a, b]) => [sh(a), b] as [number, number]) } });
    for (const h of res.held) doorHeld.push({ object: h.object, kind: h.kind, side: h.side, t0: sh(h.t0), t1: h.t1 < 0 ? -1 : sh(h.t1) });
    const ev = res.events;
    const w2 = (x: [number, number]) => [sh(x[0]), sh(x[1])] as [number, number];
    doors.push({ kind: run.spec.kind, side: run.spec.side, swing: res.geo.push ? 'push' : 'pull', handle: res.geo.handle, t0: Math.round(t0), t1: Math.round(t0 + res.durationMs), air: [], dyn: true, door: { x: r3(dc.x), z: r3(dc.z), yaw: r3(base0.yaw), hinge: res.geo.hs, sigma: res.geo.sigma }, events: { grip: sh(ev.grip), release: sh(ev.release), open: w2(ev.open), knocks: ev.knocks.map(sh), ...(ev.close ? { close: w2(ev.close) } : {}), ...(ev.latch !== undefined ? { latch: sh(ev.latch) } : {}), ...(ev.key ? { key: { in: sh(ev.key.in), turn: sh(ev.key.turn), out: sh(ev.key.out) } } : {}), ...(ev.through ? { through: w2(ev.through) } : {}) }, grips: res.grips.map(w2), ...(run.spec.closeBehind ? { closeBehind: true } : {}), ...(run.spec.unlock ? { unlock: true } : {}) });
    transitions.push(600);
    realWindows.push({ t0, t1: t + 1e6, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const gb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === gb.beatIndex);
      const bw = res.beatMs.get(gb.beatIndex);
      if (lively && i >= 0 && bw) lvBeats.push({ beatIndex: gb.beatIndex, t0: t0 + bw[0], moveEnd: t0 + bw[0], endT: t0 + bw[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: 'stand' };
  }

  /**
   * The table run (table.ts): the whole clip solved per frame (seated at the desk / table on the chair staging's body,
   * or standing at the stove / with a cup; the hands on the keys, the pen, the fork, the ladle, the cup) and played raw
   * (a real-motion window: the layers' idle / stance would take the hands off the things they hold). A seated task
   * starts seated (the opening rest keys are replaced); the desk / table / stove is drawn (clip.seats).
   */
  function tableSegment(run: TableRun): void {
    const res = tableRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    if (res.startsDown) { keys.length = 0; t = -1; }
    const t0 = res.startsDown ? 0 : t;
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    if (res.seat) {
      const o = at({ x: res.seat.x, z: res.seat.z, yaw: 0 });
      seats.push({ kind: res.seat.kind, x: r3(o.x), z: r3(o.z), yaw: r3(base0.yaw), h: res.seat.h, t0: 0, t1: -1 });
    }
    const sh = (x: number) => Math.round(t0 + x);
    for (const h of res.held) {
      // (the controller's frame per sample, world: as mlbSegment's binoculars)
      const mp = h.mlb ? { mlb: { path: h.mlb.path.map((row) => { const o2: number[] = [sh(row[0])]; for (let q = 1; q + 2 < row.length + 0.5; q += 3) { const w = at({ x: row[q], z: row[q + 2], yaw: 0 }); o2.push(r3(w.x), row[q + 1], r3(w.z)); } return o2; }) } } : {};
      tableHeld.push({ object: h.object as ClipHeld['object'], kind: h.kind, side: h.side, t0: sh(h.t0), t1: h.t1 < 0 ? -1 : sh(h.t1), ...mp });
    }
    const gm = res.game;
    tables.push({ kind: run.spec.kind, side: run.spec.side, t0: Math.round(t0), t1: Math.round(t0 + res.durationMs), ...(res.taps.length ? { taps: res.taps.length } : {}), ...(res.mouth.length ? { mouth: res.mouth.map(([a, b]) => [sh(a), sh(b)] as [number, number]) } : {}),
      ...(gm ? { tilts: gm.tilts.map(([a, b]) => [sh(a), sh(b)] as [number, number]), ...(gm.excite ? { excite: [sh(gm.excite[0]), sh(gm.excite[1])] as [number, number] } : {}), ...(gm.end ? { end: gm.end } : {}) } : {}) });
    transitions.push(600);
    realWindows.push({ t0: res.startsDown ? -100 : t0, t1: t + 1e6, fade: res.startsDown ? 1 : CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const gb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === gb.beatIndex);
      const w = res.beatMs.get(gb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: gb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: res.startsDown ? 'sit' : 'stand' };
  }

  /**
   * The one-handed tool run (handtool.ts, docs/handtool.md): the whole clip solved per frame (the vacuum's strokes,
   * steps and turn; the hammer's taps and blows at the bench) and played raw (a real-motion window); the tool is
   * clip.held, the workbench and its nail a seat prop, clip.handtool the window and its events (the strikes and their
   * downswings: the judge's fast windows; dyn: the vacuum steps).
   */
  /**
   * The board run (board.ts, docs/board.md): the whole clip solved per frame (the feet on a travelling board: the
   * skateboard's mount, pushes, carve and ollie; the skis' turns and pole plants; the surf's drop and turns) and played
   * raw (a real-motion window); the boards are a seat prop with their paths (world), the poles clip.held, clip.board
   * the window and its events (the judge takes the deck as the support there: judge/checks.ts rideGround).
   */
  function boardSegment(run: BoardRun): void {
    // (the clip starts on / at the board: its opening rest keys are replaced)
    keys.length = 0; t = -1;
    const mount = isMount(run.spec.sport);
    const ride = mount || isRide(run.spec.sport);
    const res = (mount ? mountRoutine : ride ? rideRoutine : boardRoutine)({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const t0 = 0;
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    const sh = (x: number) => Math.round(t0 + x);
    const w2 = (x: readonly number[]) => [sh(x[0]), sh(x[1])] as [number, number];
    const paths = mount ? mountWorldPaths(res.seat.board, res.seat.paths, at, sh) : ride ? rideWorldPaths(res.seat.board, res.seat.paths, at, sh) : res.seat.paths.map((rows) => rows.map((q) => { const w = at({ x: q[1], z: q[2], yaw: q[3] }); return [sh(q[0]), r3(w.x), r3(w.z), Math.round(w.yaw * 10) / 10, q[4], q[5], q[6]]; }));
    const corners = [[res.seat.area[0], res.seat.area[1]], [res.seat.area[2], res.seat.area[3]], [res.seat.area[0], res.seat.area[3]], [res.seat.area[2], res.seat.area[1]]].map(([x, z]) => at({ x, z, yaw: 0 }));
    const area = [Math.min(...corners.map((c) => c.x)), Math.min(...corners.map((c) => c.z)), Math.max(...corners.map((c) => c.x)), Math.max(...corners.map((c) => c.z))].map(r3);
    seats.push({ kind: res.seat.kind, x: 0, z: 0, yaw: 0, h: 0, t0: 0, t1: -1, board: { kind: res.seat.board, paths, area, ...(res.seat.wave !== undefined ? { wave: res.seat.wave } : {}) } });
    for (const h of res.held) boardHeld.push({ object: h.object, kind: 'handtool', side: h.side, t0: sh(h.t0), t1: h.t1 < 0 ? -1 : sh(h.t1) });
    const ev = res.events;
    boards.push({ kind: run.spec.sport, t0: 0, t1: Math.round(t0 + res.durationMs) + 100000, air: ev.air.map(w2), dyn: ev.dyn.map(w2), ...(ev.pushes.length ? { pushes: ev.pushes.map(w2) } : {}), ...(ev.turns.length ? { turns: ev.turns.map((x) => ({ t0: sh(x.t0), t1: sh(x.t1), dir: x.dir })) } : {}), ...(ev.plants.length ? { plants: ev.plants.map((x) => ({ t: sh(x.t), side: x.side })) } : {}), ...(ev.glides?.length ? { glides: ev.glides.map((x) => [x[0], sh(x[1]), sh(x[2])] as [string, number, number]) } : {}) });
    transitions.push(600);
    realWindows.push({ t0: -100, t1: t + 1e6, fade: 1, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const gb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === gb.beatIndex);
      const w = res.beatMs.get(gb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: gb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: 'stand' };
  }

  /**
   * The fishing / archery run (fishbow.ts, docs/fishbow.md): the whole clip solved per frame (the cast, the wait, the
   * hook set, the pumps, the lift-out; the arrows' picks, nocks, draws, aims and releases) and played raw (a real-motion
   * window); the rod / bow / arrows / quiver are clip.held (their paths turned into the world), the pond / the target
   * seat props, clip.fishbow the window and its events (the forward stroke, the hook set and the releases: the judge's
   * fast windows).
   */
  function fishBowSegment(run: FishBowRun): void {
    const res = fishBowRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const t0 = t;
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    const dirW = (x: number, z: number) => [x * Math.cos(r) + z * Math.sin(r), -x * Math.sin(r) + z * Math.cos(r)];
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    const sh = (x: number) => Math.round(t0 + x);
    const w2 = (x: readonly number[]) => [sh(x[0]), sh(x[1])] as [number, number];
    for (const st of res.seats) {
      const o = at({ x: st.x, z: st.z, yaw: st.yaw });
      seats.push({ kind: st.kind, x: r3(o.x), z: r3(o.z), yaw: r3(o.yaw), h: st.h, t0: 0, t1: -1 });
    }
    /** A path's rows into the world: [t, x, y, z, ...rest] (an arrow's rows carry a direction [dx, dy, dz] after). */
    const rowsW = (rows: unknown, dir: boolean) => (rows as number[][]).map((q) => {
      const p = at({ x: q[1], z: q[3], yaw: 0 });
      const out = [sh(q[0]), r3(p.x), q[2], r3(p.z), ...q.slice(4)];
      if (dir) { const [dx, dz] = dirW(q[4], q[6]); out[4] = r3(dx); out[6] = r3(dz); }
      return out;
    });
    for (const h of res.held) {
      const fb: Record<string, unknown> = { ...h.fb };
      if (fb.line) fb.line = rowsW(fb.line, false);
      if (fb.path) fb.path = rowsW(fb.path, true);
      for (const key of ['load', 'crank'] as const) if (fb[key]) fb[key] = (fb[key] as number[][]).map((q) => [sh(q[0]), ...q.slice(1)]);
      for (const key of ['fish', 'pick', 'out', 'nock', 'rel'] as const) if (typeof fb[key] === 'number') fb[key] = sh(fb[key] as number);
      if (fb.draw) fb.draw = (fb.draw as number[][]).map(w2);
      if (fb.picks) fb.picks = (fb.picks as number[]).map(sh);
      fbHeld.push({ object: h.object, kind: 'fishbow', side: h.side, t0: sh(h.t0), t1: h.t1 < 0 ? -1 : sh(h.t1), fb } as ClipHeld);
    }
    const ev = res.events;
    fishBows.push({ kind: run.spec.kind, side: run.spec.side, t0: Math.round(t0), t1: Math.round(t0 + res.durationMs), air: [], dyn: false, fast: ev.fast.map(w2), ...(ev.back && ev.fwd ? { cast: { back: w2(ev.back), fwd: w2(ev.fwd), rel: sh(ev.rel!), land: sh(ev.land!), bite: sh(ev.bite!), hook: sh(ev.hook!), liftOut: sh(ev.liftOut!) } } : {}), ...(ev.arrows ? { arrows: ev.arrows.map((a) => ({ pick: sh(a.pick), nock: sh(a.nock), draw: w2(a.draw), rel: sh(a.rel), hit: sh(a.hit) })) } : {}) });
    transitions.push(600);
    realWindows.push({ t0, t1: t + 1e6, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const gb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === gb.beatIndex);
      const w = res.beatMs.get(gb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: gb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: 'stand' };
  }

  function handToolSegment(run: HandToolRun): void {
    const res = handToolRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const t0 = t;
    // (walkstyle.ts's tightrope: the walker stands on its platform from the clip's start: the lead-in keys raised onto it)
    if (res.seat?.kind === 'tightrope') for (const k of keys) if (k.tMs <= t0) k.root = { ...k.root, y: r3(k.root.y + res.seat.h) };
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    const sh = (x: number) => Math.round(t0 + x);
    const w2 = (x: readonly number[]) => [sh(x[0]), sh(x[1])] as [number, number];
    if (res.seat) {
      const o = at({ x: 0, z: 0, yaw: 0 });
      const nl = res.seat.nail, pr = res.seat.prep;
      // (prep.ts: its paths' first column is run time)
      const shP = (rows?: readonly (readonly number[])[]) => rows?.map((x) => [sh(x[0]), ...x.slice(1)]);
      seats.push({ kind: res.seat.kind, x: r3(o.x), z: r3(o.z), yaw: r3(base0.yaw), h: res.seat.h, t0: 0, t1: -1, ...(res.seat.len !== undefined ? { len: res.seat.len } : {}), ...(nl ? { nail: { x: r3(nl.x), z: r3(nl.z), path: nl.path.map(([a, b]) => [sh(a), b] as [number, number]) } } : {}), ...(pr ? { prep: { ...pr, ...(pr.cut ? { cut: shP(pr.cut) } : {}), ...(pr.slices ? { slices: shP(pr.slices) } : {}), ...(pr.sweep ? { sweep: shP(pr.sweep) } : {}), ...(pr.dough ? { dough: { ...pr.dough, path: shP(pr.dough.path)! } } : {}), ...(pr.kerf ? { kerf: shP(pr.kerf) } : {}), ...(pr.drop !== undefined ? { drop: sh(pr.drop) } : {}) } } : {}), ...(res.seat.craft ? { craft: craftSeatShift(res.seat.craft, sh) } : {}) });
    }
    for (const h of res.held) {
      if (h.stroll) {
        // (stroll.ts: the prop's points per sample and the scenery's spots into the world)
        const S = h.stroll;
        const path = S.path.map((row) => { const o2: number[] = [sh(row[0])]; for (let q = 0; q < S.np; q++) { const i = 1 + 3 * q; const w = at({ x: row[i], z: row[i + 2], yaw: 0 }); o2.push(r3(w.x), row[i + 1], r3(w.z)); } return [...o2, ...row.slice(1 + 3 * S.np)]; });
        const spots = (S.spots ?? []).map((q) => { const w = at({ x: q[0], z: q[1], yaw: q[2] }); return [r3(w.x), r3(w.z), Math.round(w.yaw * 10) / 10, q[3]]; });
        handHeld.push({ object: h.object, kind: 'stroll', side: h.side, t0: 0, t1: -1, stroll: { kind: S.kind, np: S.np, path, spots } } as ClipHeld);
        continue;
      }
      handHeld.push({ object: h.object, kind: 'handtool', side: h.side, t0: sh(h.t0), t1: h.t1 < 0 ? -1 : sh(h.t1) } as ClipHeld);
    }
    const ev = res.events;
    handTools.push({ kind: run.spec.kind, side: run.spec.side, t0: Math.round(t0), t1: Math.round(t0 + res.durationMs), air: [], dyn: ev.steps.length > 0, ...(ev.pushes.length ? { pushes: ev.pushes.map(w2) } : {}), ...(ev.steps.length ? { steps: ev.steps.map(w2) } : {}), ...(ev.turn ? { turn: w2(ev.turn) } : {}), ...(ev.strikes.length ? { strikes: ev.strikes.map((x) => ({ t: sh(x.t), kind: x.kind })) } : {}), ...(ev.down.length ? { fast: ev.down.map((w) => [sh(w[0]), sh(w[1] + 120)] as [number, number]) } : {}), ...prepClipEvents(ev as PrepEvents, sh), ...(ev.stroll ? { stroll: strollClipEvents(ev.stroll, sh) } : {}), ...(ev.walkstyle ? { walkstyle: walkStyleClipEvents(ev.walkstyle, sh), ...(ev.walkstyle.slides ? { slides: ev.walkstyle.slides.map((x) => [x[0], sh(x[1]), sh(x[2])] as ['l' | 'r', number, number]) } : {}) } : {}), ...(ev.outdoor ? { outdoor: outdoorClipEvents(ev.outdoor, sh) } : {}), ...(ev.craft ? { craft: craftClipEvents(ev.craft, sh) } : {}) });
    transitions.push(600);
    realWindows.push({ t0, t1: t + 1e6, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const gb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === gb.beatIndex);
      const w = res.beatMs.get(gb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: gb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: 'stand' };
  }

  /**
   * The moonwalk / tai chi / stretch run (flow.ts, docs/flow.md): the whole clip solved per frame and played raw (a
   * real-motion window); clip.flow carries the window, its kind and events (dyn: the moonwalk's glide and toe stand, a
   * moving support; slides: a foot flat and gliding back on purpose, which the judge's foot_sliding lets slide).
   */
  function flowSegment(run: FlowRun): void {
    const res = flowRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const t0 = t;
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    const sh = (x: number) => Math.round(t0 + x);
    const w2 = (x: readonly number[]) => [sh(x[0]), sh(x[1])] as [number, number];
    const ev = res.events;
    const sp = run.spec;
    flows.push({ kind: sp.kind, side: sp.side, t0: Math.round(t0), t1: Math.round(t0 + res.durationMs), air: [], dyn: res.dyn,
      ...(ev.slides.length ? { slides: ev.slides.map(([s2, a, b]) => [s2, sh(a), sh(b)] as ['l' | 'r', number, number]) } : {}), ...(ev.pops.length ? { pops: ev.pops.map(sh) } : {}),
      ...(ev.glide ? { glide: w2(ev.glide) } : {}), ...(ev.toe ? { toe: w2(ev.toe) } : {}), ...(ev.steps.length ? { steps: ev.steps.map(w2) } : {}),
      ...(Object.keys(ev.phases).length ? { phases: Object.fromEntries(Object.entries(ev.phases).map(([k2, v]) => [k2, w2(v)])) } : {}) });
    transitions.push(600);
    realWindows.push({ t0, t1: t + 1e6, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const gb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === gb.beatIndex);
      const w = res.beatMs.get(gb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: gb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: 'stand' };
  }

  /**
   * The macarena / shoe-tying / binoculars run (mlb.ts, docs/mlb.md): the whole clip solved per frame and played raw (a
   * real-motion window); the laces and the binoculars are clip.held 'laces' / 'binoculars' records (their points per
   * sample, world), the point a 'point' record; clip.mlb carries the window, its kind, events and moving-support windows
   * (dyn: the macarena's jumps, the kneel down / up; air: the jumps' flights).
   */
  function mlbSegment(run: MlbRun): void {
    const res = mlbRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    // (the baby is in the arms from the start: the opening rest keys are replaced)
    if (res.startsHeld) { keys.length = 0; t = -1; }
    const t0 = res.startsHeld ? 0 : t;
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      const n0 = keys.length;
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
      // (the shoulders' lift: a shiver's hunch, selfcare.ts)
      if (k.shoulders && keys.length > n0) keys[keys.length - 1].shoulders = k.shoulders;
    }
    const sh = (x: number) => Math.round(t0 + x);
    const w2 = (x: readonly number[]) => [sh(x[0]), sh(x[1])] as [number, number];
    for (const h of res.held) {
      if (!h.path) { mlbHeld.push({ object: 'point', kind: 'point', side: h.side, t0: sh(h.t0), t1: h.t1 < 0 ? -1 : sh(h.t1) }); continue; }
      const path = h.path.map((row) => { const outRow: number[] = [sh(row[0])]; for (let q = 1; q + 2 < row.length + 0.5; q += 3) { const o = at({ x: row[q], z: row[q + 2], yaw: 0 }); outRow.push(r3(o.x), row[q + 1], r3(o.z)); } return outRow; });
      mlbHeld.push({ object: h.object === 'point' ? 'binoculars' : h.object, kind: 'mlb', side: h.side, t0: 0, t1: -1, mlb: { path } });
    }
    const ev = res.events;
    const sp = run.spec;
    mlbs.push({ kind: sp.kind, side: sp.side, t0: Math.round(t0), t1: Math.round(t0 + res.durationMs), air: ev.air.map(w2), dyn: ev.dyn.map(w2),
      ...(res.bpm !== undefined ? { bpm: res.bpm } : {}), ...(ev.counts.length ? { counts: ev.counts.map(sh) } : {}), ...(ev.swirls.length ? { swirls: ev.swirls.map(w2) } : {}), ...(ev.turns.length ? { turns: ev.turns } : {}),
      ...(Object.keys(ev.phases).length ? { phases: Object.fromEntries(Object.entries(ev.phases).map(([k2, v]) => [k2, w2(v)])) } : {}),
      ...(ev.focus.length ? { focus: ev.focus.map(w2) } : {}), ...(ev.scan.length ? { scan: ev.scan } : {}), ...(ev.pulls.length ? { pulls: ev.pulls.map(w2) } : {}),
      ...(ev.bars?.length ? { bars: ev.bars.map(sh) } : {}), ...(ev.steps?.length ? { steps: ev.steps.map(([sd, nm, a0, a1]) => [sd, nm, sh(a0), sh(a1)] as [typeof sd, string, number, number]) } : {}),
      ...(ev.shots?.length ? { shots: ev.shots.map(sh) } : {}), ...(ev.zooms?.length ? { zooms: ev.zooms.map(w2) } : {}), ...(ev.rocks?.length ? { rocks: ev.rocks.map(sh) } : {}), ...(ev.pats?.length ? { pats: ev.pats.map(sh) } : {}), ...(ev.hoop ? { hoop: ev.hoop } : {}), ...(ev.trick ? { trick: ev.trick } : {}), ...(ev.variant ? { variant: ev.variant } : {}) });
    transitions.push(600);
    realWindows.push({ t0: res.startsHeld ? -100 : t0, t1: t + 1e6, fade: res.startsHeld ? 1 : CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const gb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === gb.beatIndex);
      const w = res.beatMs.get(gb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: gb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: 'stand' };
  }

  /**
   * The juggling / yoga / jacket run (jugyoga.ts, docs/jugyoga.md): the whole clip solved per frame and played raw (a
   * real-motion window) with the shoulders' lift per key. The juggling balls are clip.held 'ball' records on their
   * paths (world), the jacket a clip.held 'jacket' record (its cloth points per sample, world) and its coat stand a
   * clip.seats 'coatstand'; clip.jugyoga carries the window and its events (dyn: it steps / stands on one leg).
   */
  function jySegment(run: JyRun): void {
    const res = jyRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const t0 = t;
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      const n0 = keys.length;
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
      if (k.shoulders && keys.length > n0) keys[keys.length - 1].shoulders = k.shoulders;
    }
    const sh = (x: number) => Math.round(t0 + x);
    const w2 = (x: readonly number[]) => [sh(x[0]), sh(x[1])] as [number, number];
    for (const b of res.balls) {
      const path = b.path.map(([tm, x, y, z]) => { const o = at({ x, z, yaw: 0 }); return [sh(tm), r3(o.x), y, r3(o.z)] as [number, number, number, number]; });
      jyHeld.push({ object: 'ball', kind: 'ball', side: run.spec.side, t0: 0, t1: -1, ball: { type: b.type, r: b.r, path } });
    }
    if (res.jacket) {
      const J = res.jacket;
      const path = J.path.map((row) => { const outRow: number[] = [sh(row[0])]; for (let q = 1; q + 2 < row.length + 0.5; q += 3) { const o = at({ x: row[q], z: row[q + 2], yaw: 0 }); outRow.push(r3(o.x), row[q + 1], r3(o.z)); } return outRow; });
      jyHeld.push({ object: 'jacket', kind: 'jacket', side: run.spec.side, t0: 0, t1: -1, jacket: { path } });
      const o = at({ x: J.stand.x, z: J.stand.z, yaw: J.stand.yaw });
      seats.push({ kind: 'coatstand', x: r3(o.x), z: r3(o.z), yaw: r3(o.yaw), h: 0, t0: 0, t1: -1 });
    }
    const ev = res.events;
    const sp = run.spec;
    jys.push({ kind: sp.kind, side: sp.side, t0: Math.round(t0), t1: Math.round(t0 + res.durationMs), air: [], dyn: res.dyn,
      ...(ev.throws.length ? { throws: ev.throws.map(([tm, h, bb]) => [sh(tm), h, bb] as [number, 'l' | 'r', number]), catches: ev.catches.map(([tm, h, bb]) => [sh(tm), h, bb] as [number, 'l' | 'r', number]), apex: ev.apex } : {}), ...(ev.headTop !== undefined ? { headTop: ev.headTop } : {}),
      ...(ev.hold ? { hold: w2(ev.hold) } : {}), ...(ev.prayer ? { prayer: w2(ev.prayer) } : {}), ...(ev.overhead ? { overhead: w2(ev.overhead) } : {}),
      ...(Object.keys(ev.phases).length ? { phases: Object.fromEntries(Object.entries(ev.phases).map(([k2, v]) => [k2, w2(v)])) } : {}) });
    transitions.push(600);
    realWindows.push({ t0, t1: t + 1e6, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const gb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === gb.beatIndex);
      const w = res.beatMs.get(gb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: gb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: 'stand' };
  }

  /**
   * The fencing / bowling / rope run (fencebowl.ts, docs/fencebowl.md): the whole clip solved per frame and played raw
   * (a real-motion window; the root carries its own height up the rope). The foil is a clip.held 'foil' record in the
   * sword hand, the bowling ball a clip.held 'ball' record on its path (world) with the lane a clip.seats
   * 'bowling_lane' (the pins' strike), the rope a clip.seats 'rope'; clip.fencebowl carries the window, its moving
   * support (dyn), the slide / the hang (air, hang) and the fast downswing / lunges (fast) for the judge.
   */
  function fwSegment(run: FwRun | FlwRun): void {
    if (isFlwRun(run)) { flwSegment(run); return; }
    const res = fwRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const t0 = t;
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    const sh = (x: number) => Math.round(t0 + x);
    const w2 = (x: readonly number[]) => [sh(x[0]), sh(x[1])] as [number, number];
    const sp = run.spec;
    const ev = res.events;
    if (sp.kind === 'fence') fwHeld.push({ object: 'foil', kind: 'fence', side: sp.side, t0: 0, t1: -1 });
    if (res.ball) {
      const path = res.ball.path.map(([tm, x, y, z]) => { const o = at({ x, z, yaw: 0 }); return [sh(tm), r3(o.x), y, r3(o.z)] as [number, number, number, number]; });
      fwHeld.push({ object: 'ball', kind: 'ball', side: sp.side, t0: 0, t1: ev.release !== undefined ? sh(ev.release) : -1, ball: { type: res.ball.type, r: res.ball.r, path } });
    }
    if (res.lane) {
      const o = at({ x: res.lane.x, z: res.lane.z, yaw: 0 });
      seats.push({ kind: 'bowling_lane', x: r3(o.x), z: r3(o.z), yaw: r3(o.yaw), h: 0, t0: 0, t1: -1, bowl: { strike: res.lane.strike >= 0 ? sh(res.lane.strike) : -1, bx: r3(res.lane.ballX - res.lane.x) } });
    }
    if (res.rope) {
      const o = at({ x: res.rope.x, z: res.rope.z, yaw: 0 });
      seats.push({ kind: 'rope', x: r3(o.x), z: r3(o.z), yaw: r3(o.yaw), h: 0, t0: 0, t1: -1 });
    }
    fws.push({ kind: sp.kind, side: sp.side, t0: Math.round(t0), t1: Math.round(t0 + res.durationMs), air: res.air.map(w2), dyn: res.dyn, fast: res.fast.map(w2),
      ...(ev.hang ? { hang: w2(ev.hang) } : {}),
      ...(ev.guard.length ? { guard: ev.guard.map(w2) } : {}), ...(ev.advances.length ? { advances: ev.advances.map(w2) } : {}), ...(ev.retreats.length ? { retreats: ev.retreats.map(w2) } : {}),
      ...(ev.lunges.length ? { lunges: ev.lunges.map((l) => [sh(l[0]), sh(l[1]), sh(l[2])] as [number, number, number]) } : {}), ...(ev.parry ? { parry: w2(ev.parry) } : {}), ...(ev.riposte ? { riposte: w2(ev.riposte) } : {}),
      ...(ev.steps.length ? { steps: ev.steps.map(w2) } : {}), ...(ev.pushaway !== undefined ? { pushaway: sh(ev.pushaway) } : {}), ...(ev.top !== undefined ? { top: sh(ev.top) } : {}), ...(ev.slide ? { slide: w2(ev.slide) } : {}),
      ...(ev.release !== undefined ? { release: sh(ev.release) } : {}), ...(ev.strike !== undefined && ev.strike >= 0 ? { strike: sh(ev.strike) } : {}),
      ...(ev.cycles.length ? { cycles: ev.cycles.map(w2) } : {}), ...(ev.topAt !== undefined ? { topAt: sh(ev.topAt) } : {}) });
    transitions.push(600);
    realWindows.push({ t0, t1: t + 1e6, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const gb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === gb.beatIndex);
      const w = res.beatMs.get(gb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: gb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: 'stand' };
  }

  /**
   * The crawl / climbing wall / windmill run (floorwall.ts, docs/floorwall.md): the whole clip solved per frame and
   * played raw (a real-motion window; the root carries its own height up the wall). The props are clip.seats
   * ('laser_beams', 'crawl_bar', 'climb_wall', 'break_mat'); clip.floorwall carries the window and the judge's windows
   * (floor: the body on its hands / knees / forearms / back; hang: on the wall's holds; dyn: the windmill's rotations;
   * drop: off the wall).
   */
  function flwSegment(run: FlwRun): void {
    const res = flwRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const t0 = t;
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    const sh = (x: number) => Math.round(t0 + x);
    const w2 = (x: readonly number[]) => [sh(x[0]), sh(x[1])] as [number, number];
    for (const p of res.props) {
      const o = at({ x: p.x, z: p.z, yaw: p.yaw });
      const { kind, x: _x, z: _z, yaw: _y, ...geo } = p as FlwProp;
      // (a trampoline's dip rows, workout.ts: the run's clock onto the clip's)
      seats.push({ kind, x: r3(o.x), z: r3(o.z), yaw: r3(o.yaw), h: 0, t0: 0, t1: -1, flw: geo.dips ? { ...geo, dips: geo.dips.map((d) => [sh(d[0]), ...d.slice(1)]) } : geo });
    }
    const sp = run.spec;
    const ev = res.events;
    flws.push({ kind: sp.kind, t0: Math.round(t0), t1: Math.round(t0 + res.durationMs), floor: res.floor.map(w2), hang: res.hang.map(w2), dyn: res.dyn.map(w2), drop: res.drop.map(w2),
      ...(sp.low ? { low: true } : {}), ...(sp.under ? { under: sp.under } : {}),
      ...(ev.gait ? { gait: w2(ev.gait) } : {}), ...(ev.rotations?.length ? { rotations: ev.rotations.map(w2) } : {}), ...(ev.freeze ? { freeze: w2(ev.freeze) } : {}),
      ...(ev.topAt !== undefined ? { topAt: sh(ev.topAt) } : {}), ...(ev.release !== undefined ? { release: sh(ev.release) } : {}), ...(ev.land !== undefined ? { land: sh(ev.land) } : {}),
      // (a knee slide / the limbo / the dab, celebrate.ts: the run-up's flights, the act's windows, times and values)
      ...(res.air.length ? { air: res.air.map(w2) } : {}), ...(res.toe.length ? { toe: res.toe.map(w2) } : {}),
      ...(ev.cel ? { cel: { win: Object.fromEntries(Object.entries(ev.cel.win).map(([k2, v]) => [k2, v.map(w2)])), at: Object.fromEntries(Object.entries(ev.cel.at).map(([k2, v]) => [k2, v.map(sh)])), val: ev.cel.val } } : {}) });
    transitions.push(600);
    realWindows.push({ t0, t1: t + 1e6, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const gb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === gb.beatIndex);
      const w = res.beatMs.get(gb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: gb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: 'stand' };
  }

  /**
   * The reaction run (react.ts, docs/react.md): the whole clip solved per frame (a startle, a tantrum, a laugh) and
   * played raw (a real-motion window) with the shoulders' lift per key; a pointing finger is clip.held, the eyes on the
   * target / the stimulus are the routine's own; clip.react carries the window and its events (dyn: it hops, stamps or
   * steps; air: the hop's flight).
   */
  function reactSegment(run: ReactRun): void {
    const res = reactRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const t0 = t;
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      const n0 = keys.length;
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
      if (k.shoulders && keys.length > n0) keys[keys.length - 1].shoulders = k.shoulders;
    }
    const sh = (x: number) => Math.round(t0 + x);
    const w2 = (x: readonly number[]) => [sh(x[0]), sh(x[1])] as [number, number];
    for (const h of res.held) phoneHeld.push({ object: h.object, kind: h.kind, side: h.side, t0: sh(h.t0), t1: h.t1 < 0 ? -1 : sh(h.t1) });
    const ev = res.events;
    const sp = run.spec;
    // (docs/emote.md: a cry or a sneeze stands, judged as any stance; the panic is a moving support only over its run)
    const still = sp.kind === 'cry' || sp.kind === 'sneeze';
    reacts.push({ kind: sp.kind, side: sp.side, t0: Math.round(t0), t1: Math.round(t0 + res.durationMs), air: ev.air.map(w2), dyn: !still, ...(sp.point ? { point: true } : {}), ...(sp.big ? { big: true } : {}),
      ...(sp.sudden ? { sudden: true } : {}), ...(sp.sob ? { sob: true } : {}), ...(sp.elbow ? { elbow: true } : {}),
      ...(ev.run ? { run: w2(ev.run), dynSpan: w2(ev.run) } : {}), ...(ev.reversals?.length ? { reversals: ev.reversals.map(w2) } : {}), ...(ev.fast?.length ? { fast: ev.fast.map(w2) } : {}), ...(ev.knees ? { knees: w2(ev.knees) } : {}),
      ...(ev.sobs.length ? { sobs: ev.sobs.map(sh) } : {}), ...(ev.eyes.length ? { eyes: ev.eyes.map(w2) } : {}), ...(ev.wipes.length ? { wipes: ev.wipes.map(w2) } : {}), ...(ev.sniffs.length ? { sniffs: ev.sniffs.map(sh) } : {}),
      ...(ev.hitches.length ? { hitches: ev.hitches.map(sh) } : {}), ...(ev.snap ? { snap: w2(ev.snap) } : {}), ...(ev.cover ? { cover: w2(ev.cover) } : {}), ...(ev.rubs.length ? { rubs: ev.rubs.map(w2) } : {}),
      ...(ev.stim !== undefined ? { stim: sh(ev.stim) } : {}), ...(ev.flinch ? { flinch: w2(ev.flinch) } : {}), ...(ev.steps.length ? { steps: ev.steps.map(w2) } : {}), ...(ev.chest ? { chest: w2(ev.chest) } : {}), ...(ev.breaths.length ? { breaths: ev.breaths.map(sh) } : {}), ...(ev.looks.length ? { looks: ev.looks.map(sh) } : {}),
      ...(ev.pounds.length ? { pounds: ev.pounds.map(sh) } : {}), ...(ev.stamps.length ? { stamps: ev.stamps.map(sh) } : {}), ...(ev.shakes.length ? { shakes: ev.shakes.map(w2) } : {}), ...(ev.flail ? { flail: w2(ev.flail) } : {}), ...(ev.turn ? { turn: w2(ev.turn) } : {}), ...(ev.huffs.length ? { huffs: ev.huffs.map(sh) } : {}),
      ...(ev.point.length ? { points: ev.point.map(w2) } : {}), ...(ev.bouts.length ? { bouts: ev.bouts.map(w2) } : {}), ...(ev.hz !== undefined ? { hz: ev.hz } : {}), ...(ev.slaps.length ? { slaps: ev.slaps.map(sh) } : {}), ...(ev.tear ? { tear: w2(ev.tear) } : {}) });
    transitions.push(600);
    realWindows.push({ t0, t1: t + 1e6, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const gb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === gb.beatIndex);
      const w = res.beatMs.get(gb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: gb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: 'stand' };
  }

  /**
   * The phone run (phone.ts, docs/phone.md): the whole clip solved per frame (the phone out of the pocket, to the ear
   * while talking or up high in front for a selfie, glances and taps at the screen, back into the pocket) and played raw
   * (a real-motion window); the phone (and a peace sign) is clip.held, the eyes are on the screen in its glances
   * (clip.gaze kind 'call' / 'selfie'), and clip.phone carries the window and its events (dyn: the steps of a turn).
   */
  function phoneSegment(run: PhoneRun): void {
    const res = phoneRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const t0 = t;
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    const sh = (x: number) => Math.round(t0 + x);
    const w2 = (x: readonly number[]) => [sh(x[0]), sh(x[1])] as [number, number];
    for (const h of res.held) phoneHeld.push({ object: h.object, kind: h.kind, side: h.side, t0: sh(h.t0), t1: h.t1 < 0 ? -1 : sh(h.t1) });
    const ev = res.events;
    for (const w of ev.screen) gazeWins.push({ kind: run.spec.kind, side: run.spec.side, t0: sh(w[0]), t1: sh(w[1]) });
    for (const w of ev.poses) gazeWins.push({ kind: run.spec.kind, side: run.spec.side, t0: sh(w[0] - 150), t1: sh(w[1]) });
    phones.push({ kind: run.spec.kind, side: run.spec.side, t0: Math.round(t0), t1: Math.round(t0 + res.durationMs), air: [], dyn: ev.steps.length > 0, ...(ev.ear ? { ear: w2(ev.ear) } : {}), ...(ev.screen.length ? { screen: ev.screen.map(w2) } : {}), ...(ev.taps.length ? { taps: ev.taps.map(sh) } : {}), ...(ev.shots.length ? { shots: ev.shots.map(sh) } : {}), ...(ev.poses.length ? { poses: ev.poses.map(w2) } : {}), ...(ev.gestures ? { gestures: ev.gestures } : {}), ...(ev.nods ? { nods: ev.nods } : {}), ...(ev.steps.length ? { steps: ev.steps.map(w2) } : {}), ...(ev.ring !== undefined ? { ring: sh(ev.ring) } : {}) });
    transitions.push(600);
    realWindows.push({ t0, t1: t + 1e6, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const gb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === gb.beatIndex);
      const w = res.beatMs.get(gb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: gb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: 'stand' };
  }

  /**
   * The chore run (chores.ts, docs/chores.md): the whole clip solved per frame (standing at the sink / the board / the
   * counter, or stepping along to the second plant; the hands on the plate and the sponge, the iron, the shirt, the
   * can) and played raw (a real-motion window); the furniture is a seat prop (clip.seats, its animation in `chore`),
   * the things in the hands are clip.held (the shirt's folds and the can's pours with them).
   */
  function choreSegment(run: ChoreRun): void {
    const res = choreRoutine({ run, from: cur.joints, rest: restJ, seed: decision.lively?.seed ?? 0 });
    const t0 = t;
    const base0 = cur.base;
    const r = (base0.yaw * Math.PI) / 180;
    const at = (o: { x: number; z: number; yaw: number }): BaseRoot => ({ x: base0.x + o.x * Math.cos(r) + o.z * Math.sin(r), z: base0.z - o.x * Math.sin(r) + o.z * Math.cos(r), yaw: base0.yaw + o.yaw });
    let last: State = cur;
    for (const k of res.keys) {
      last = { joints: k.joints, base: at(k.root), lift: 0, y: k.root.y };
      push(t0 + k.tMs, last, k.beatIndex, k.kind, 'linear', 'real');
    }
    const sh = (x: number) => Math.round(t0 + x);
    const w2 = (x: readonly number[]) => [sh(x[0]), sh(x[1])] as [number, number];
    const o = at({ x: 0, z: 0, yaw: 0 });
    const c = res.seat.chore;
    seats.push({ kind: res.seat.kind, x: r3(o.x), z: r3(o.z), yaw: r3(base0.yaw), h: res.seat.h, t0: 0, t1: -1, chore: { m: c.m, ...(c.plates ? { plates: c.plates.map(w2) } : {}), ...(c.pre !== undefined ? { pre: c.pre } : {}), ...(c.tap ? { tap: c.tap.map(w2) } : {}), ...(c.shift ? { shift: c.shift.map(([a, b]) => [sh(a), b] as [number, number]) } : {}), ...(c.pots ? { pots: c.pots.map(([x, z]) => [r3(x), r3(z)] as [number, number]) } : {}) } });
    for (const h of res.held) {
      const rec: ClipHeld = { object: h.object, kind: 'chore', side: h.side, t0: sh(h.t0), t1: h.t1 < 0 ? -1 : sh(h.t1), ...(h.racked ? { racked: true } : {}) };
      if (h.cloth) {
        const wp = (p: readonly number[]) => { const q = at({ x: p[0], z: p[2], yaw: 0 }); return [r3(q.x), p[1], r3(q.z)]; };
        rec.cloth = { path: h.cloth.path.map((row) => [sh(row[0]), ...row.slice(1)] as [number, ...number[]]), lay: [...wp(h.cloth.lay), r3(base0.yaw)], to: wp(h.cloth.to), first: h.cloth.first };
      }
      if (h.pour) rec.pour = { on: h.pour.on.map(w2), floor: h.pour.floor };
      choreHeld.push(rec);
    }
    const ev = res.events;
    const dyn = ev.steps.length > 0;
    chores.push({ kind: run.spec.kind, side: run.spec.side, t0: Math.round(t0), t1: Math.round(t0 + res.durationMs), air: [], dyn, ...(ev.strokes.length ? { strokes: ev.strokes.length } : {}), ...(ev.circles ? { circles: Math.round(ev.circles * 10) / 10 } : {}), ...(ev.plates.length ? { plates: ev.plates.map(w2) } : {}), ...(ev.pours.length ? { pours: ev.pours.map(w2) } : {}), ...(ev.folds.length ? { folds: ev.folds.map((f) => ({ kind: f.kind, t0: sh(f.t0), t1: sh(f.t1) })) } : {}), ...(ev.steps.length ? { steps: ev.steps.map(w2) } : {}), ...(ev.shift ? { shift: w2(ev.shift) } : {}), ...(ev.stacked !== undefined ? { stacked: sh(ev.stacked) } : {}) });
    transitions.push(600);
    realWindows.push({ t0, t1: t + 1e6, fade: CHAIR_FADE_MS, joints: 'all' });
    gaitWindows.push([t0, t]);
    for (const gb of run.beats) {
      const i = beats.findIndex((x) => x.beatIndex === gb.beatIndex);
      const w = res.beatMs.get(gb.beatIndex);
      if (lively && i >= 0 && w) lvBeats.push({ beatIndex: gb.beatIndex, t0: t0 + w[0], moveEnd: t0 + w[0], endT: t0 + w[1], legs: '__real', head: '__real', root: 'stay', gait: false, airborne: false, target: last.joints, dominant: dominantOf(beats[i].hand), cyclicHead: false, ...(lvBeats.length === 0 ? { stanceOffFromStart: true } : {}) });
    }
    cur = { joints: last.joints, base: last.base, lift: 0, y: last.y, legs: 'stand' };
  }

  /** A whole-body segment: dense keys from the adapted mocap, crossfaded from the current pose, root aligned to it. */
  function wholeBodySegment(beat: BeatDecision, seg: AdaptedSegment, budget: number | undefined): void {
    const b = beat.beatIndex;
    const t0 = t;
    const from = cur;
    const r = (from.base.yaw * Math.PI) / 180;
    // feet stay planted through the crossfade: the segment is placed so its feet midpoint lands where the current
    // pose's feet are (body frame, blended in with the crossfade weight), and its legs keep the current stance
    const planted = plantFeet(seg.frames, from.joints);
    seg = { ...seg, frames: planted.frames };
    const { ox, oz } = planted;
    const place = (f: SegFrame, w = 1): BaseRoot => {
      const dx = f.dx + ox * w, dz = f.dz + oz * w;
      return { x: from.base.x + dx * Math.cos(r) + dz * Math.sin(r), z: from.base.z - dx * Math.sin(r) + dz * Math.cos(r), yaw: from.base.yaw + f.yaw };
    };
    const fade = fadeMs(maxDisplacement(from, { joints: seg.frames[0].joints, base: from.base, lift: 0 }));
    let last: State = from;
    for (let k = 1; k < seg.frames.length; k++) {
      const f = seg.frames[k];
      const tr = k * seg.dtMs;
      const w = smooth01(tr / fade);
      const joints = w >= 1 ? f.joints : (Object.fromEntries(JOINTS.map((j) => [j, slerpEuler(from.joints[j], f.joints[j], w)])) as JointPose);
      last = { joints, base: place(f, w), lift: f.lift * w };
      push(t0 + tr, last, b, 'pose', 'linear', 'real');
    }
    const segEnd = t;
    if (genericArms && realClearOn()) clearRealArms(keys, keys.findIndex((k) => k.tMs > t0 && k.role === 'real') - 1);
    // the script asks for more time: hold the last frame (the layers keep it alive)
    const extra = Math.min(SEG_MAX_EXTRA_HOLD_MS, Math.max(0, (budget ?? 0) - seg.durationMs));
    let landed: State = { ...last, lift: 0 };
    // a recorded end pose outside the joint limits (a deep bow) cannot go through the layers (they clamp): the real
    // window then also covers the hold and the return, and the layers take over once the body is back in limits
    const beyond = outOfLimits(landed.joints);
    if (extra > 120) push(t + extra, landed, b, 'hold', 'linear', 'real');
    // a recorded jump that stops while the knees still absorb the landing: stand up out of it, feet planted
    // (settleLegs), on the landing-recovery rise (JUMP_RISE_MS, jumpRiseCurve), with the return to rest alongside
    const jumpTake = beat.root === 'hop' || !!getPoseOrDefault('legs', beat.poses.legs).airborne || seg.frames.some((f) => f.lift > 0.02);
    const settle = !beyond && jumpTake ? settleLegs(landed.joints, restJ) : undefined;
    if (settle) {
      const away = beat.returnToRest ? awayFromRest(landed.joints, restJ) : [];
      const back = { ...landed.joints, ...Object.fromEntries(away.map((j) => [j, [...restJ[j]]])) } as JointPose;
      const retMs = away.length ? transitionMs(beat.tempo, maxDisplacement(landed, { ...landed, joints: back })) : 0;
      const ease = keyEasing('ease_in_out'), ts = t, n = Math.ceil(Math.max(JUMP_RISE_MS, retMs) / JUMP_KEY_MS);
      let j = landed.joints;
      for (let k = 1; k <= n; k++) {
        const tt = ts + (k * Math.max(JUMP_RISE_MS, retMs)) / n;
        j = settle(jumpRiseCurve((tt - ts) / JUMP_RISE_MS));
        const w = retMs ? ease(Math.min(1, (tt - ts) / retMs)) : 0;
        for (const a of away) j[a] = slerpEuler(landed.joints[a], restJ[a], w);
        push(tt, { ...landed, joints: j }, b, k === n && away.length ? 'pose' : 'hold', 'linear', k === n && away.length ? 'return' : 'recover');
      }
      landed = { ...landed, joints: j };
    } else if (beat.returnToRest) {
      // the upper body comes back to rest; the legs keep where the recording left the feet (planted, no slide), unless
      // the recording's legs could not be planted, or its end pose is outside the joint limits (a deep bow ends with
      // the pelvis pitched: the layers would clamp it after the real window and fold the legs): then the whole body returns
      const away = planted.ik && !beyond ? awayFromRest(landed.joints, restJ) : awayFromRest(landed.joints, restJ, 0.5, JOINTS);
      if (away.length) {
        const back: State = { ...landed, joints: { ...landed.joints, ...Object.fromEntries(away.map((j) => [j, [...restJ[j]]])) } as JointPose };
        push(t + transitionMs(beat.tempo, maxDisplacement(landed, back)), back, b, 'pose', 'ease_in_out', 'return');
        landed = back;
      }
    }
    realWindows.push({ t0, t1: beyond ? t : segEnd, fade, joints: 'all' });
    if (lively) lvBeats.push({
      beatIndex: b, t0, moveEnd: Math.min(segEnd, t0 + fade), endT: t, legs: '__real', head: '__real', root: beat.root,
      gait: false, airborne: false, target: landed.joints, dominant: dominantOf(beat.hand), cyclicHead: false,
    });
    const hipsY = fk(landed.joints, { x: 0, y: 0, z: 0, yaw: 0 }).hips[1] + groundOffset(landed.joints, { x: 0, y: 0, z: 0, yaw: 0 });
    const legs = hipsY > 0.8 ? 'stand' : hipsY > 0.55 ? 'crouch' : 'sit';
    cur = { joints: landed.joints, base: landed.base, lift: 0, legs, ...(legs === 'stand' ? { carryLegs: Object.fromEntries(PART_JOINTS.legs.map((j) => [j, [...landed.joints[j]]])) as Partial<JointPose> } : {}) };
  }

  // 6. final short settle on the last pose
  const lastBeat = beats.length ? beats[beats.length - 1].beatIndex : -1;
  const idleTail = !lastDanced && !!style?.mannerisms.length && L.tail && L.events;
  push(t + (lastDanced ? DANCE_FINAL_MS : FINAL_SETTLE_MS + (idleTail ? PERSONALITY_TAIL_MS : 0)), cur, lastBeat, 'hold', 'ease_out', 'settle');
  keys[keys.length - 1].easing = 'linear';
  // a clip that ends dancing plays raw to its end (no fade back to the layered keys in the last hold)
  if (lastDanced && realWindows.length) realWindows[realWindows.length - 1].t1 = keys[keys.length - 1].tMs + 1000;

  // hand-to-face touches (docs/handface.md): the hand solved onto the face of each key's own head pose
  const faceKeyWins = addFaceContact(keys, beats, effective);
  // a staged module's windows: the clip is that module's (the generic-clip passes below leave it alone)
  const stagedWins = [seats, falls, acros, swims, hops, grooms, balls, greets, gyms, tables, chores, swings, doors, marches, prays, phones, handTools, boards, fishBows, reacts, jys, fws, flws, flows, mlbs].some((a) => a.length > 0);
  // (a staged module's clip keeps its beats in sequence: the beat overlap is for generic clips)
  if (stagedWins && (overlapped || perDof || movingHolds.size)) return compileClipDetailed(decisionIn, { ...opts0, beatOverlap: 0, plateau: false, movingHold: false });
  // beat keys C1 (sample.ts PLATEAU): a generic clip's keys play through their beat keys
  const tangents = genericClip && !stagedWins && (opts.plateau ?? plateauOn()) ? ('plateau' as const) : undefined;
  const clearOpts = lively ? { forwardFirst: true, ...(!stagedWins && clearFeasibleOn() ? { feasible: true } : {}) } : undefined;
  clearArmPaths(keys, clearOpts);
  for (const j of [...phraseJoins].reverse()) bakePhraseJoin(keys, j, clearOpts);
  for (const j of [...beatJoins].reverse()) bakeBeatJoin(keys, j, clearOpts);
  /** The joins (by the beat that starts early) that touch the beats bs: the beat itself or the one it starts from. */
  const joinsAt = (bs: number[]) => beatJoins.filter((j) => bs.includes(j.beat) || bs.includes(j.kR.beatIndex)).map((j) => j.beat);
  // anatomy (docs/anatomy.md): every key a human body can make, and every key-to-key path too; on a generic clip
  // (lively, no staged module) the arm paths go round the shoulder's cone, direct, timed by travel (docs/gen-bench.md
  // "Arm paths"; HUMANOID_ARM_PATH=0 restores the old paths)
  const anatomy = finalizeKeys(keys, lively && !stagedWins ? { arm: { intrusion: armIntrusion } } : undefined);
  // shoulder elevation (a shrug): the rig has no clavicle, so poses that lift the girdle carry it as a channel
  addShoulderLift(keys, beats, effective);
  if (style && L.arcs) addArcs(keys, style, armIntrusion, blendJoints);
  if (clearOpts?.feasible) clearSampledArms(keys, tangents);

  // 6. overlapping action: per-joint delays from the clip's typical transition time; the final settle is stretched
  // so the most delayed joint still lands on the last pose before the clip ends (follow-through, never cut off).
  const refMs = transitions.length ? Math.min(OVERLAP_REF_MS[1], Math.max(OVERLAP_REF_MS[0], median(transitions))) : 0;
  const driver = opts.overlapDriver ?? (leads.length ? leads.reduce((a, c) => (c.disp > a.disp ? c : a)).lead : 'hips');
  // joint-angle coupling (docs/coupling.md): (b) the mocap onset lags replace the share chain when on
  const cpl = resolveCoupling(decision.coupling, opts.coupling);
  const lagMs = cpl?.timing && (opts.overlap ?? OVERLAP_LAG) > 0 ? mocapOverlapDelays(refMs, driver) : overlapDelays(refMs, opts.overlap ?? OVERLAP_LAG, driver);
  if (style && L.lag && style.asym > 0 && refMs > 0) {
    // asymmetry: the secondary arm of two-handed beats trails the dominant one (breaks twinning)
    for (const s of secondaryLag) for (const j of PART_JOINTS[s === 'l' ? 'left_arm' : 'right_arm']) lagMs[j] = (lagMs[j] ?? 0) + Math.round(80 * style.asym);
  }
  const maxLag = Math.max(0, ...Object.values(lagMs));
  if (maxLag > 0 && keys.length > 1) {
    const last = keys[keys.length - 1];
    let lastMove = keys.length - 2;
    while (lastMove > 0 && sameJoints(keys[lastMove].joints, last.joints)) lastMove--;
    const need = keys[lastMove + 1].tMs + maxLag + OVERLAP_SETTLE_MS;
    if (need > last.tMs) last.tMs = need;
    guardLaggedArms(keys, lagMs, !!clearOpts?.feasible, tangents);
  }

  // the idle tail stays only where a mannerism plays in it (tailTrimOn)
  let untrimmedT: number | undefined;
  if (idleTail && style && !stagedWins && tailTrimOn() && keys.length > 2) {
    const last = keys[keys.length - 1];
    const tail0 = last.tMs - PERSONALITY_TAIL_MS;
    if (!scheduleEvents(style, timings, holdWindows(keys)).some((e) => e.tMs + e.durMs > tail0)) {
      let lastMove = keys.length - 2;
      while (lastMove > 0 && sameJoints(keys[lastMove].joints, last.joints)) lastMove--;
      const need = maxLag > 0 ? keys[lastMove + 1].tMs + maxLag + OVERLAP_SETTLE_MS : 0;
      const t1 = Math.max(keys[keys.length - 2].tMs + FINAL_SETTLE_MS, need, Math.min(last.tMs, tail0));
      if (t1 !== last.tMs) { untrimmedT = last.tMs; last.tMs = t1; }
    }
  }
  const durationMs = keys[keys.length - 1].tMs;
  const faceWins = faceWindowTimes(faceKeyWins, maxLag > 0 ? lagMs : {});
  const idle0 = opts.idle ?? decision.idle ?? IDLE_STRENGTH;
  // energy does not scale the idle layer (measured: low-energy profiles at x0.9 idle cost 0.004 realism, more frozen frames)
  const s100Idle = s100 && s100.layers.idle ? s100 : undefined;
  const idle = s100Idle ? styledIdleStrength(idle0, s100Idle.idle, IDLE_STRENGTH) : idle0;
  // personality style events (flourishes at beat arrivals, mannerisms in quiet windows), applied at sampling time
  const styleSpec = style && L.events ? { events: scheduleEvents(style, timings, holdWindows(keys)) } : undefined;
  // liveliness schedule (stance, weight shifts, re-plants, gaze, arms), applied at sampling time
  // the held prop and the loaded arms' windows (carry.ts): from the grasp (else the start) to the release (else the end)
  const held: ClipHeld[] = [];
  const loadedWins: { side: 'l' | 'r'; t0: number; t1: number }[] = [];
  const cSpec = [...carryInfo.values()][0]?.spec;
  if (cSpec && carryWins.some((w) => w.role === 'hold')) {
    const pickW = carryWins.find((w) => w.role === 'pick'), putW = carryWins.find((w) => w.role === 'put');
    const h0 = pickW ? pickW.moveEnd : 0, h1 = putW ? putW.moveEnd : -1;
    held.push({ object: cSpec.object, kind: cSpec.kind, side: cSpec.side, t0: Math.round(h0), t1: h1 < 0 ? -1 : Math.round(h1) });
    // (the arm sway of the loaded arms is muted from the rise to the put-down: a loaded arm hangs still)
    for (const sd of loadedSides(cSpec)) loadedWins.push({ side: sd, t0: Math.round(pickW ? pickW.moveEnd : 0), t1: Math.round(putW ? putW.moveEnd : durationMs + 1000) });
  }
  held.push(...lookHeld, ...instHeld, ...toolHeld, ...groomHeld, ...ballHeld, ...gymHeld, ...tableHeld, ...choreHeld, ...swingHeld, ...doorHeld, ...phoneHeld, ...handHeld, ...boardHeld, ...fbHeld, ...jyHeld, ...fwHeld, ...mlbHeld);
  const livelySpec = lively ? scheduleLively(lively, lvBeats, { durationMs, holds: holdWindows(keys), gait: gaitWindows, ...(LIVELY_FOOT_HANDOFF ? { swings: gaitSwings } : {}) }) : undefined;
  if (livelySpec && loadedWins.length) livelySpec.arms = { ...livelySpec.arms, loaded: loadedWins };
  // move from the hips (lively/spec.ts HIP_LEAD, opt-in): a generic clip's standing trunk bends partly at the pelvis
  if (livelySpec && !stagedWins && hipLeadOn()) { const v = hipLeadV(); livelySpec.stance = { ...livelySpec.stance, hipLead: 1, ...(v ? { hipLeadV: v } : {}) }; }
  // pose calibration (posecal.ts, HUMANOID_POSE_CAL): the trunk and head poses split between their joints as real takes do
  const poseCal = livelySpec && !stagedWins ? poseCalMode() : undefined;
  if (livelySpec && poseCal) livelySpec.stance = { ...livelySpec.stance, poseCal };
  // hold life (lively/spec.ts HOLD_BOB, opt-in): the soft knees drift slowly, the hips sink and rise a few mm
  if (livelySpec && !stagedWins && holdBobOn()) livelySpec.stance = { ...livelySpec.stance, bob: holdBob(livelySpec.seed) };
  // body weight (lively/body.ts, opt-in switches): the hips and knees carry the upper body's moves
  const bodySpec = livelySpec && !stagedWins ? bodySpecOf(durationMs) : undefined;
  if (livelySpec && bodySpec) livelySpec.stance = { ...livelySpec.stance, body: bodySpec };
  // a larger pelvis roll in the weight shifts (lively/spec.ts PELVIS_ROLL_UP, opt-in)
  if (livelySpec && !stagedWins && pelvisRollOn()) livelySpec.stance = { ...livelySpec.stance, roll: PELVIS_ROLL_UP };
  // feet off the line (lively/spec.ts STAGGER_M): a generic clip's square / wide stance stands one foot a little ahead
  const stagger = livelySpec && lively && !stagedWins && staggerOn() ? stanceStagger(lively.stance, livelySpec.seed) : undefined;
  if (livelySpec && stagger) livelySpec.stance = { ...livelySpec.stance, stagger };
  // heavy parts move slower (lively/spec.ts PART_TIME): a generic clip's trunk joints get their own transition times
  if (livelySpec && !stagedWins && partTimeOn()) livelySpec.partTime = { sigma: PART_SIGMA, shift: PART_SHIFT, off: partTimeOff(keys, danceWindows, realWindows) };
  if (livelySpec) for (const r of turnRecs) holdTurnPivots(keys, r, livelySpec.stance);
  if (livelySpec) for (const r of spinRecs) holdSpinPivot(keys, r, livelySpec.stance);
  // secondary motion (docs/secondary.md): absent when off for both acting and dance (the clip is then as before)
  const secSpec = secondarySpecOf(decision, opts, danceWindows, accents, DANCE_FADE_MS, cycleLimbs);
  // (a) the coupling layer: absent when off (the clip is then exactly as before)
  const cpSpec = couplingSpecOf(cpl, beats.map((b, bi) => ({ beatIndex: b.beatIndex, poses: effective[bi], ...(b.alternate ? { alternate: b.alternate } : {}) })), libRest, { dance: danceWindows, real: realWindows, cycleLimbs });
  const idOf = (lv: typeof livelySpec, lastT?: number) => 'hclip_' + hashString(JSON.stringify({ p: decision.prompt, k: keys.map((k, i) => (lastT !== undefined && i === keys.length - 1 ? { ...k, tMs: lastT } : k)).map((k) => (k.arc ? [k.tMs, k.joints, k.root, k.easing, k.kind, k.arc] : [k.tMs, k.joints, k.root, k.easing, k.kind])), ...(maxLag ? { lag: lagMs } : {}), ...(idle > 0 ? { idle } : {}), ...(styleSpec ? { style: styleSpec, shift: style!.shift } : {}), ...(lv ? { lively: lv } : {}), ...(realWindows.length ? { real: realWindows } : {}), ...(secSpec ? { secondary: secSpec } : {}), ...(cpSpec ? { coupling: cpSpec } : {}), ...(s100 ? { s100 } : {}), ...(faceWins.length ? { face: faceWins } : {}) }));
  const id = idOf(livelySpec);
  // the idle layer's seed ignores the body-facing switch (lively spec `face`), so HUMANOID_FACING=0 changes only the facing
  // (nor the hip-lead switch: HUMANOID_HIP_LEAD=1 changes only the trunk)
  // (nor the tail trim: the seed is the clip's with the untrimmed tail)
  // (nor the stagger: HUMANOID_STANCE_STAGGER=1 changes only the feet)
  // (nor the part timing: HUMANOID_PART_TIME=1 changes only the trunk's timing)
  const seedSpec0 = livelySpec?.partTime ? (({ partTime: _p, ...rest }) => rest)(livelySpec) : livelySpec;
  // (nor the pose calibration: HUMANOID_POSE_CAL changes only the trunk's and head's split)
  const seedSpec = seedSpec0?.stance.hipLead || seedSpec0?.stance.stagger || seedSpec0?.stance.roll !== undefined || seedSpec0?.stance.poseCal || seedSpec0?.stance.bob || seedSpec0?.stance.body ? { ...seedSpec0, stance: (({ hipLead: _h, hipLeadV: _v, stagger: _s, roll: _r, poseCal: _c, bob: _b, body: _bd, ...st }) => st)(seedSpec0.stance) } : seedSpec0;
  const idSeed = seedSpec?.face ? idOf((({ face: _f, ...rest }) => rest)(seedSpec), untrimmedT) : seedSpec !== livelySpec || untrimmedT !== undefined ? idOf(seedSpec, untrimmedT) : id;
  // 7. idle layer (applied at sampling time): seeded by the clip id, so it is deterministic per clip
  const shift0 = style && L.idle && style.shift !== 1 ? style.shift : 1;
  // (HUMANOID_IDLE_CALM, lively/body.ts IDLE_CALM_SHIFT: a generic clip's idle sway is smaller, so the hips move with the action)
  const shift1 = livelySpec ? Math.round(shift0 * (!stagedWins && idleCalmOn() ? IDLE_CALM_SHIFT : LIVELY_IDLE_SHIFT) * 1000) / 1000 : shift0;
  const shift = s100Idle ? Math.round(shift1 * s100Idle.shift * 1000) / 1000 : shift1;
  const seed = cpl ? offIdleSeed(decision, opts) ?? idleSeed(idSeed) : s100 ? offStyleIdleSeed(decision, opts) ?? idleSeed(idSeed) : idleSeed(idSeed);
  const idleSpec = idle > 0 ? { idle: { strength: idle, seed, ...(shift !== 1 ? { shift } : {}), ...(gaitWindows.length ? { quiet: gaitWindows } : {}), ...(s100Idle ? idleStyleOf(s100Idle) : {}), ...(loadedWins.length ? { loaded: loadedWins } : {}), ...(genericArms && idleRangeOn() ? { feasible: true } : {}), ...(genericArms && idleGateOn() ? { smoothGate: true, keepRange: true } : {}), ...(genericArms && layerClearOn() ? { layerClear: true } : {}) } } : {};
  const clipOut: CompiledClip = { id, prompt: decision.prompt, durationMs, keys, ...(tangents ? { tangents } : {}), ...(maxLag ? { lagMs } : {}), ...idleSpec, ...(styleSpec ? { style: styleSpec } : {}), ...(livelySpec ? { lively: livelySpec } : {}), ...(realWindows.length ? { real: realWindows } : {}), ...(anatomy ? { anatomy } : {}), ...(danceGrids.length ? { dance: danceGrids } : {}), ...(secSpec ? { secondary: secSpec } : {}), ...(cpSpec ? { coupling: cpSpec } : {}), ...(faceWins.length ? { face: faceWins } : {}), ...(seats.length ? { seats } : {}), ...(falls.length ? { falls } : {}), ...(acros.length ? { acro: acros } : {}), ...(held.length ? { held } : {}), ...(gazeWins.length ? { gaze: gazeWins } : {}), ...(swims.length ? { swim: swims } : {}), ...(hops.length ? { hop: hops } : {}), ...(grooms.length ? { groom: grooms } : {}), ...(balls.length ? { ball: balls } : {}), ...(greets.length ? { greet: greets } : {}), ...(gyms.length ? { gym: gyms } : {}), ...(tables.length ? { table: tables } : {}), ...(chores.length ? { chore: chores } : {}), ...(swings.length ? { swing: swings } : {}), ...(doors.length ? { door: doors } : {}), ...(marches.length ? { march: marches } : {}), ...(prays.length ? { pray: prays } : {}), ...(phones.length ? { phone: phones } : {}), ...(handTools.length ? { handtool: handTools } : {}), ...(boards.length ? { board: boards } : {}), ...(fishBows.length ? { fishbow: fishBows } : {}), ...(reacts.length ? { react: reacts } : {}), ...(jys.length ? { jugyoga: jys } : {}), ...(fws.length ? { fencebowl: fws } : {}), ...(flws.length ? { floorwall: flws } : {}), ...(flows.length ? { flow: flows } : {}), ...(mlbs.length ? { mlb: mlbs } : {}), ...(runs.length ? { run: runs } : {}) };
  // hand paths (hand-path.ts, docs/gen-bench.md "Hand paths"): a generic clip's arm strokes travel a nearly straight
  // path in the body's root frame on the script's strike and load beats (a gesture only where it bows further than real
  // ones), the arm solved along it, outside dance runs, cycles, real-motion windows, gaits and hands near the floor
  // (HUMANOID_STROKE_DIR, docs/gen-bench.md "Adjustable poses": only the strike beats whose arm line sends the stroke
  // down, "drive the arm diagonally down": the hand comes down along the stroke, not across first and down after)
  const strokeDirBeats = !handPathOn() && strokeDirOn() && genericClip && lively && !stagedWins ? lvBeats.filter((x) => strikeBeats.has(x.beatIndex) && (['left_arm', 'right_arm'] as const).some((a) => STROKE_DOWN_RE.test((decision.plan.script?.beats[x.beatIndex]?.body?.[a] ?? '').toLowerCase()))) : [];
  if ((handPathOn() || strokeDirBeats.length) && genericClip && lively && !stagedWins) {
    const off = [...partTimeOff(keys, danceWindows, realWindows), ...gaitWindows.map(([a, b]) => [Math.round(a), Math.round(b)] as [number, number])].sort((a, b) => a[0] - b[0]);
    const strike = (handPathOn() ? lvBeats.filter((x) => fastBeats.has(x.beatIndex)) : strokeDirBeats).map((x) => [Math.round(x.t0), Math.round(x.endT)] as [number, number]);
    clipOut.handPath = { off, ...(strike.length ? { strike } : {}) };
    // (a clip id of its own, so caches keyed by it tell the two apart; the idle layer's seed is set above, without it)
    clipOut.id = 'hclip_' + hashString(JSON.stringify({ id, handPath: clipOut.handPath }));
  }
  // foot lock (footlock.ts, docs/gen-bench.md "Footfalls"): on a generic clip of the script path (it carries the lively
  // character; no staged module's windows) planted feet stay on their spots outside the gaits and the beats with
  // footwork of their own, and step when the pose moves them
  if (footLockOn() && lively && !stagedWins) {
    // a beat with footwork of its own, from the move into it to its last key; airborne keys
    const own: [number, number][] = [];
    for (let i = 0; i < keys.length; i++) {
      const bk = keys[i].beatIndex;
      if ((ownFeetBeats.has(bk) && (i === 0 || keys[i - 1].beatIndex !== bk)) || (keys[i].lift ?? 0) > 0) {
        let j = i;
        while (j + 1 < keys.length && ((ownFeetBeats.has(bk) && keys[j + 1].beatIndex === bk) || (keys[j + 1].lift ?? 0) > 0)) j++;
        own.push([Math.round(i ? keys[i - 1].tMs : 0), Math.round(j + 1 < keys.length ? keys[j + 1].tMs : durationMs + 1000)]);
        i = j;
      }
    }
    const skip: [number, number][] = [...own, ...gaitWindows.map(([a, b]) => [Math.round(a), Math.round(b)] as [number, number]), ...realWindows.filter((w) => w.joints === 'all' || w.joints.some((j) => j.endsWith('ankle') || j.endsWith('knee') || j.endsWith('hip'))).map((w) => [Math.round(w.t0 - w.fade), Math.round(w.t1 + w.fade)] as [number, number])];
    // a foot tap's standing foot stays locked through the tap (it slid 6-10 cm as the tap's pelvis shift moved it)
    // the body's travel (key to key, the root over 0.15 m/s): the foot lock's support leaves a walk's weight to its steps
    const travel: [number, number][] = [];
    if (supportOn()) for (let i = 1; i < keys.length; i++) {
      const a = keys[i - 1], b = keys[i], dt = b.tMs - a.tMs;
      if (dt > 0 && Math.hypot(b.root.x - a.root.x, b.root.z - a.root.z) / (dt / 1000) > 0.15) {
        const last = travel[travel.length - 1];
        if (last && a.tMs <= last[1]) last[1] = Math.round(b.tMs); else travel.push([Math.round(a.tMs), Math.round(b.tMs)]);
      }
    }
    clipOut.footlock = { skip, ...(tapHolds.length && tapLockOn() ? { hold: tapHolds } : {}), ...(travel.length ? { travel } : {}) };
  }
  // a thrown ball (ball.ts): the throw's motion as it is, the ball in the throwing hand until the release, then flying
  if (!ballRun && !swingRun && !doorRun && !fbRun && !fwRun && throwsBall(decision.prompt)) {
    const hand = beats.map((b) => b.hand).find((h) => h === 'left' || h === 'right');
    const tb = throwBall(clipOut, hand === 'left' ? 'l' : 'r');
    if (tb) { clipOut.held = [...(clipOut.held ?? []), tb.held]; clipOut.ball = [tb.win]; }
  }
  // the arm speed budget's check (docs/gen-bench.md "Arm paths"): the hands' peak speed in each plain move as the keys
  // play it with the overlap lag and the face touches (60 Hz); a move still over the budget gets the time it needs on a second pass
  if (armBudget && armMoves.length && !opts.armStretch) {
    const plain = { id: clipOut.id, prompt: '', durationMs, keys, ...(maxLag ? { lagMs } : {}), ...(faceWins.length ? { face: faceWins } : {}), ...(tangents ? { tangents } : {}) };
    const stretch: Record<number, number> = {};
    const win = armWindowOn();
    for (const m of armMoves) {
      let prev: ReturnType<typeof fk> | undefined, peak = 0;
      // (ARM_WINDOW: the lag tail is measured while this beat still holds, not into the next beat's move: lava@9101's
      // beat 1 was charged with beat 2's hop take-off and stretched the full 1.6x)
      let holdEnd = m.t1;
      if (win) for (const k of keys) if (k.beatIndex === m.b && k.tMs > holdEnd) holdEnd = k.tMs;
      const end = Math.min(durationMs, m.t1 + maxLag, ...(win ? [Math.max(m.t1 + 1000 / 60, holdEnd)] : []));
      for (let tt = m.t0; tt <= end; tt += 1000 / 60) {
        const sm = sampleClip(plain, tt);
        const w = fk(sm.joints, sm.root);
        if (prev) for (const j of ['l_wrist', 'r_wrist'] as const) peak = Math.max(peak, 60 * Math.hypot(w[j][0] - prev[j][0], w[j][1] - prev[j][1], w[j][2] - prev[j][2]));
        prev = w;
      }
      const cap = m.peak ?? ARM_SPEED.peak;
      if (peak > cap * ARM_SPEED.slack) stretch[m.b] = Math.min(ARM_SPEED.maxStretch, Math.max(stretch[m.b] ?? 1, peak / cap));
    }
    // (a join whose composed move asks for more time is played in sequence instead: stretched, sleepy_yawn@9101's eye
    // rub took 3.7 s in place of 1.4)
    const slowJoins = joinsAt(Object.keys(stretch).map(Number));
    if (slowJoins.length) return compileClipDetailed(decisionIn, { ...opts0, beatOverlapSkip: [...(opts.beatOverlapSkip ?? []), ...slowJoins] });
    if (Object.keys(stretch).length) return compileClipDetailed(decisionIn, { ...opts0, armStretch: stretch });
  }
  // the played-speed guard (PLAY_SPEED): the clip as it plays (every layer) at 60 Hz; a beat whose move is still too
  // fast gets its time stretched on one more pass
  if (playSpeedOn() && genericArms && (opts.playRound ?? 0) < PLAY_SPEED.rounds && lvBeats.length) {
    const st = playStretchOf(clipOut, lvBeats.filter((x) => stretchable.has(x.beatIndex) && x.legs !== '__dance'), runs.map((r) => [r.t0, r.t1] as [number, number]), fastBeats.size ? fastBeats : undefined);
    if (st) {
      // (a later round compounds on the earlier one's stretch, up to maxStretch in all)
      const prev = opts.playStretch ?? {}, next: Record<number, number> = { ...prev };
      let grew = false;
      for (const [k, v] of Object.entries(st)) { const n = Math.min(PLAY_SPEED.maxStretch, (prev[+k] ?? 1) * v); if (n > (prev[+k] ?? 1) + 0.01) { next[+k] = n; grew = true; } }
      const slowJoins = joinsAt(Object.keys(st).map(Number));
      if (slowJoins.length && !opts.playRound) return compileClipDetailed(decisionIn, { ...opts0, beatOverlapSkip: [...(opts.beatOverlapSkip ?? []), ...slowJoins] });
      if (grew) {
        // (kept only if the clip stays within the clip-length limit and the stretched in-betweens go no further out of
        // range than the unstretched ones: a longer gap between two keys can carry the spline past a shoulder's twist
        // limit, story_hands@9101 seed 3333)
        const r = compileClipDetailed(decisionIn, { ...opts0, playStretch: next, playRound: (opts.playRound ?? 0) + 1 });
        if (r.clip.durationMs > Math.max(clipOut.durationMs, PLAY_SPEED.maxMs) || rangeFrames(r.clip) > rangeFrames(clipOut)) return { clip: clipOut, warnings };
        return r;
      }
    }
  }
  return { clip: clipOut, warnings };
}

/** Frames (30 Hz, keys + lag before the sampler's projection) with a joint more than 20 deg past its range. */
function rangeFrames(clip: CompiledClip): number {
  const plain = { id: clip.id, prompt: '', durationMs: clip.durationMs, keys: clip.keys, ...((clip as LaggedClip).lagMs ? { lagMs: (clip as LaggedClip).lagMs } : {}), ...((clip as LaggedClip).tangents ? { tangents: (clip as LaggedClip).tangents } : {}) } as LaggedClip;
  let n = 0;
  for (let t = 0; t <= clip.durationMs; t += 1000 / 30) if (jointViolations(sampleClip(plain, t, { anatomy: false }).joints, 20).length) n++;
  return n;
}

/**
 * The played-speed guard's measurement (PLAY_SPEED): the clip's keys sampled as they play (overlap lag, face touches,
 * real-motion windows) at 60 Hz; every joint's speed over each 33 ms step (the judge's 30 fps at every phase) and its change
 * over the next step. A step past the trigger in a beat's move (its start to PLAY_SPEED.settleMs after its arrival; not
 * in a run, which has its own limit) asks that beat for speed / target more time, or sqrt(accel / accelTarget) for an
 * acceleration spike. Returns the per-beat stretch, or undefined when nothing is too fast.
 */
export function playStretchOf(clip: CompiledClip, beats: LivelyBeatInfo[], runWins: [number, number][], fast?: Set<number>): Record<number, number> | undefined {
  if (!beats.length) return undefined;
  // (the keys as they play with the overlap lag, the face touches and the real-motion windows, everywhere; where a joint
  // is past PLAY_SPEED.screen there, the clip with its lively layer too (the body's facing turn and the stance's chest
  // counter added ~1 m/s to a hand: story_hands@9101 4.6 -> 5.7); the idle and the foot lock add little speed and cost
  // a whole-clip track / plan to sample)
  const plain = { id: clip.id, prompt: '', durationMs: clip.durationMs, keys: clip.keys, ...(clip.lagMs ? { lagMs: clip.lagMs } : {}), ...(clip.face ? { face: clip.face } : {}), ...(clip.real ? { real: clip.real } : {}), ...(clip.tangents ? { tangents: clip.tangents } : {}) };
  const layered = clip.lively ? { ...plain, lively: clip.lively, ...(clip.style ? { style: clip.style } : {}) } : undefined;
  const h = 1000 / 60, n = Math.floor(clip.durationMs / h);
  const P: ReturnType<typeof fk>[] = [];
  for (let i = 0; i <= n; i++) { const s = sampleClip(plain, i * h); P.push(fk(s.joints, s.root)); }
  const pv = (A: ReturnType<typeof fk>[], i: number, j: JointName): [number, number, number] => { const a = A[i][j], c = A[i + 2][j]; return [(c[0] - a[0]) * 30, (c[1] - a[1]) * 30, (c[2] - a[2]) * 30]; };
  const L: ReturnType<typeof fk>[] = [];
  if (layered) {
    const hot = new Set<number>();
    for (let i = 0; i + 2 <= n; i++) if (JOINTS.some((j) => Math.hypot(...pv(P, i, j)) > PLAY_SPEED.screen)) for (let k = i - 2; k <= i + 4; k++) if (k >= 0 && k <= n) hot.add(k);
    for (const i of hot) { const s = sampleClip(layered, i * h); L[i] = fk(s.joints, s.root); }
  }
  // (a step is read off the layered samples where both its ends have one, else off the keys)
  const vel = (i: number, j: JointName) => pv(L[i] && L[i + 2] ? L : P, i, j);
  const out: Record<number, number> = {};
  for (let i = 0; i + 2 <= n; i++) {
    const t = (i + 1) * h;
    if (runWins.some(([a, b]) => t >= a - 50 && t <= b + 50)) continue;
    const bt = beats.find((x) => t >= x.t0 && t <= x.endT);
    if (!bt || t > bt.moveEnd + PLAY_SPEED.settleMs) continue;
    let need = 1;
    // (a strike or its load (strike.ts) is allowed the hands' speed of real ones, under the judge's smoothness limit)
    const [trig, tgt] = fast?.has(bt.beatIndex) ? [Math.max(PLAY_SPEED.trigger, STRIKE.peak + 0.15), Math.max(PLAY_SPEED.target, STRIKE.peak)] : [PLAY_SPEED.trigger, PLAY_SPEED.target];
    for (const j of JOINTS) {
      const v = vel(i, j), sp = Math.hypot(...v);
      if (sp > trig) need = Math.max(need, sp / tgt);
      if (i + 4 <= n && !L[i] === !L[i + 4]) {
        const w = vel(i + 2, j), acc = Math.hypot(w[0] - v[0], w[1] - v[1], w[2] - v[2]) * 30;
        if (acc > PLAY_SPEED.accel) need = Math.max(need, Math.sqrt(acc / PLAY_SPEED.accelTarget));
      }
    }
    if (need > 1) out[bt.beatIndex] = Math.min(PLAY_SPEED.maxStretch, Math.max(out[bt.beatIndex] ?? 1, need));
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Coupling on (docs/coupling.md): the idle layer keeps the seed of the same decision compiled without coupling, so
 * an A/B differs by the coupling only (the idle seed is otherwise derived from the clip id, which the spec changes).
 */
export function offIdleSeed(decision: SequenceDecision, opts: CompileOptions): number | undefined {
  return (compileClipDetailed(decision, { ...opts, coupling: null }).clip as LaggedClip).idle?.seed;
}

/**
 * Real motion over the pose path (partial segments): replace the beat's keys from keys[i0] (the beat's start) to the
 * segment's end with 30 fps keys that sample the pose path for every joint and take `owned` joints from the segment,
 * crossfaded in over `fade` ms. Keys after the segment are kept. Mutates `keys`.
 */
export function overlaySegment(keys: CompiledPoseKey[], i0: number, seg: AdaptedSegment, owned: JointName[], fade: number, beatIndex: number): void {
  const t0 = keys[i0].tMs;
  const sub = keys.slice(i0);
  const plain = { id: '', prompt: '', durationMs: sub[sub.length - 1].tMs, keys: sub };
  const zero = { x: 0, y: 0, z: 0, yaw: 0 };
  const dense: CompiledPoseKey[] = [];
  let prevT = t0;
  for (let k = 1; k < seg.frames.length; k++) {
    const tt = Math.round(t0 + k * seg.dtMs);
    if (tt <= prevT) continue;
    prevT = tt;
    const s = sampleClip(plain, tt);
    const w = smooth01((k * seg.dtMs) / fade);
    const joints = { ...s.joints } as JointPose;
    for (const j of owned) joints[j] = slerpEuler(s.joints[j], seg.frames[k].joints[j], w);
    const lift = Math.max(0, s.root.y - groundOffset(s.joints, zero));
    dense.push({
      tMs: tt, beatIndex, joints, easing: 'linear', kind: 'pose', role: 'real',
      root: { x: r3(s.root.x), y: r3(groundOffset(joints, zero) + lift), z: r3(s.root.z), yaw: r3(s.root.yaw) },
      ...(lift > 0.001 ? { lift: r3(lift) } : {}),
    });
  }
  const after = sub.filter((k) => k.tMs > prevT);
  keys[i0].easing = 'linear';
  keys.splice(i0 + 1, keys.length - i0 - 1, ...dense, ...after);
}

/**
 * Keys can be clear of the body while the slerp *between* them is not (an arm swinging up from a shrug to overhead
 * sweeps the elbow through the face). For each such segment, insert a midpoint key with the offending arm's shoulder
 * abducted 15-60 degrees, so the path goes around the body. Mutates `keys`.
 */
function outOfLimits(j: JointPose): boolean {
  for (const n of JOINTS) {
    const c = clampEuler(n, j[n]);
    if (c[0] !== j[n][0] || c[1] !== j[n][1] || c[2] !== j[n][2]) return true;
  }
  return false;
}

/** A phrase overlap (docs/transitions.md): the return's start key, its (removed) end key, the next move's base start key. */
export interface PhraseJoin { kH: CompiledPoseKey; kR: CompiledPoseKey; k0: CompiledPoseKey }

/**
 * Compose a phrase overlap into dense keys. The return R runs on its own curve from kH (tH) to kR (tR), its arm path
 * cleared like any key pair (clearArmPaths on the pair); the next move B runs on the base keys from k0 (t0 = tR - delta,
 * where it starts from the return's end pose). In the window each joint is R(t) * (R_end^-1 * B(t)): a joint only the
 * return moves follows the return, a joint only the next move moves follows the next move, a joint both move takes
 * both relative motions; the root (and the lift) is B's. Keys from kH to the first base key at or after tR are
 * replaced by keys every PHRASE_KEY_MS (linear: the sampler interpolates the chain C1) plus B's own keys inside the
 * window (their kind, role and beat kept, composed poses). Mutates `keys`.
 */
export function bakePhraseJoin(keys: CompiledPoseKey[], join: PhraseJoin, clearOpts?: { forwardFirst?: boolean; feasible?: boolean }): void {
  const { kH, kR, k0 } = join;
  const iH = keys.indexOf(kH), i0 = keys.indexOf(k0);
  if (iH < 0 || i0 <= iH) return;
  const tH = kH.tMs, tR = kR.tMs, t0 = k0.tMs;
  let iE = i0;
  while (iE < keys.length - 1 && keys[iE].tMs < tR) iE++;
  const tE = keys[iE].tMs;
  if (tE <= t0) return;
  const ret: CompiledPoseKey[] = [{ ...kH, joints: { ...kH.joints }, easing: kH.easing }, { ...kR, joints: { ...kR.joints }, tMs: tR }];
  clearArmPaths(ret, clearOpts);
  const base = keys.slice();
  const inner = keys.slice(i0 + 1, iE);
  const n = Math.max(1, Math.ceil((tE - tH) / PHRASE_KEY_MS));
  const times = new Map<number, CompiledPoseKey | null>();
  for (let k = 1; k < n; k++) {
    const tt = Math.round(tH + ((tE - tH) * k) / n);
    if (!inner.some((x) => Math.abs(x.tMs - tt) < PHRASE_KEY_MS / 3) && Math.abs(tt - t0) >= PHRASE_KEY_MS / 3) times.set(tt, null);
  }
  times.set(t0, k0);
  for (const x of inner) times.set(x.tMs, x);
  const endQ = Object.fromEntries(JOINTS.map((j) => [j, eulerToQuat(kR.joints[j], new Quaternion()).invert()])) as Record<JointName, Quaternion>;
  const qr = new Quaternion(), qb = new Quaternion();
  const out: CompiledPoseKey[] = [];
  for (const tt of [...times.keys()].sort((a, b) => a - b)) {
    const src = times.get(tt) ?? null;
    const r = sampleKeysRaw(ret, Math.min(tt, tR));
    let joints: JointPose, root: RootTransform, lift = 0;
    if (tt < t0) {
      joints = r.joints as JointPose;
      root = { ...kH.root, y: r3(groundOffset(joints, { x: 0, y: 0, z: 0, yaw: 0 })) };
    } else {
      const bs = sampleKeysRaw(base, tt);
      joints = {} as JointPose;
      for (const j of JOINTS) {
        eulerToQuat(r.joints[j], qr);
        eulerToQuat(bs.joints[j], qb);
        joints[j] = quatToEuler(qr.multiply(endQ[j].clone().multiply(qb))).map((v) => Math.round(v * 1000) / 1000) as Euler;
      }
      lift = Math.max(0, bs.lift);
      root = { x: r3(bs.root.x), y: r3(groundOffset(joints, { x: 0, y: 0, z: 0, yaw: 0 }) + lift), z: r3(bs.root.z), yaw: r3(bs.root.yaw) };
    }
    const k: CompiledPoseKey = src
      ? { ...src, tMs: tt, joints, root, easing: 'linear' }
      : { tMs: tt, beatIndex: tt < t0 ? kR.beatIndex : keys[iE].beatIndex, joints, root, easing: 'linear', kind: 'pose', role: tt < t0 ? 'return' : 'blend' };
    if (lift > 0.0005) k.lift = r3(lift);
    else delete k.lift;
    out.push(k);
  }
  kH.easing = 'linear';
  keys.splice(iH + 1, iE - iH - 1, ...out);
}

/**
 * Compose a beat overlap (BEAT_OVERLAP) into dense keys: the arrival R runs on its own curve from kH to kR (its arm
 * path cleared), the next move B on the base keys from k0 (t0 = tR - into, starting from the arrival's pose). Each joint
 * is R(min(t, tR)) * R_end^-1 * B(tau_j(t)), tau_j = t + lead_j * (1 - smoothstep((t - t0) / (tE - t0))) (the trunk
 * starts B early and the lead fades out by tE), B held at its start before t0; the root is R's plus B's offset from its
 * start. Keys every PHRASE_KEY_MS from kH to the first base key at or after tR (linear: a C1 chain); keys up to tR
 * belong to R's beat (the arrival keeps a key at tR, kind 'pose', its role none), the rest to B's (role 'blend'); B's
 * own keys inside the window keep their kind and role. Mutates `keys`.
 */
export interface BeatJoin extends PhraseJoin { lead: number; /** the beat whose move starts early */ beat: number; /** R's keys between kH and kR (a cycle's end), removed from the base too */ mid?: CompiledPoseKey[] }
export function bakeBeatJoin(keys: CompiledPoseKey[], join: BeatJoin, clearOpts?: { forwardFirst?: boolean; feasible?: boolean }): void {
  const { kH, kR, k0 } = join;
  const iH = keys.indexOf(kH), i0 = keys.indexOf(k0);
  if (iH < 0 || i0 <= iH) return;
  const tR = kR.tMs, t0 = k0.tMs;
  let iE = i0;
  while (iE < keys.length - 1 && keys[iE].tMs <= tR) iE++;
  const tE = keys[iE].tMs, tH = kH.tMs;
  if (tE <= tR) return;
  const ret: CompiledPoseKey[] = [{ ...kH, joints: { ...kH.joints }, easing: kH.easing }, ...(join.mid ?? []).map((k) => ({ ...k, joints: { ...k.joints } })), { ...kR, joints: { ...kR.joints }, tMs: tR }];
  if (!join.mid?.length) clearArmPaths(ret, clearOpts);
  const base = keys.slice();
  const inner = keys.slice(i0 + 1, iE);
  const n = Math.max(1, Math.ceil((tE - tH) / PHRASE_KEY_MS));
  const times = new Map<number, CompiledPoseKey | null>();
  for (const k of join.mid ?? []) times.set(k.tMs, null);
  for (let k = 1; k < n; k++) {
    const tt = Math.round(tH + ((tE - tH) * k) / n);
    if (!inner.some((x) => Math.abs(x.tMs - tt) < PHRASE_KEY_MS / 3) && Math.abs(tt - tR) >= PHRASE_KEY_MS / 3 && !(join.mid ?? []).some((x) => Math.abs(x.tMs - tt) < PHRASE_KEY_MS / 3)) times.set(tt, null);
  }
  times.set(tR, null);
  for (const x of inner) if (x.tMs !== tR) times.set(x.tMs, x);
  const endQ = Object.fromEntries(JOINTS.map((j) => [j, eulerToQuat(kR.joints[j], new Quaternion()).invert()])) as Record<JointName, Quaternion>;
  const lead = Math.min(join.lead, 0.5 * (tE - t0), t0 - tH);
  const qr = new Quaternion(), qb = new Quaternion();
  const zero = { x: 0, y: 0, z: 0, yaw: 0 };
  const b0 = sampleKeysRaw(base, t0);
  const bAt = new Map<number, ReturnType<typeof sampleKeysRaw>>();
  const bs = (tt: number) => { const x = Math.max(t0, Math.min(tE, Math.round(tt))); let v = bAt.get(x); if (!v) { v = sampleKeysRaw(base, x); bAt.set(x, v); } return v; };
  const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
  const rows = [...times.keys()].sort((x, y) => x - y).map((tt) => {
    const r = sampleKeysRaw(ret, Math.min(tt, tR));
    const g = 1 - ss((tt - t0) / Math.max(1, tE - t0));
    const bMain = bs(tt);
    const joints = {} as JointPose;
    for (const j of JOINTS) {
      const share = BEAT_LEAD_SHARE[j] ?? 0;
      const bj = share > 0 && lead > 0 ? bs(tt + lead * share * g).joints[j] : bMain.joints[j];
      eulerToQuat(r.joints[j], qr);
      eulerToQuat(bj, qb);
      joints[j] = quatToEuler(qr.multiply(endQ[j].clone().multiply(qb))).map((v) => Math.round(v * 1000) / 1000) as Euler;
    }
    return { tt, src: times.get(tt) ?? null, r, bMain, joints };
  });
  // the legs and the pelvis crossfade R(t) to B(t) over t0 .. tR (composed, a crouch's arrival and the next move's
  // weight shift add up: the feet slid and the weight left them, chicken@9101, goalie@9101, penguin@9102)
  if (BEAT_OVERLAP.legsFade) for (const x of rows) {
    const w = ss((x.tt - t0) / Math.max(1, tR - t0));
    for (const j of ['hips', ...PART_JOINTS.legs] as JointName[]) {
      eulerToQuat(x.r.joints[j], qr);
      eulerToQuat(x.bMain.joints[j], qb);
      x.joints[j] = quatToEuler(qr.slerp(qb, w)).map((v) => Math.round(v * 1000) / 1000) as Euler;
    }
  }
  // an arm the composition carries into the body or past its range (a shoulder twisted 20 deg past internal rotation,
  // cheer_team@9102; an elbow 27 deg back, disgusted@9101: projected, the wrist jerked) crossfades instead, R(t) to
  // B(t) over t0 .. tR, through the whole join
  for (const side of ['l', 'r'] as const) {
    const arm = JOINTS.filter((j) => j.startsWith(`${side}_`) && /shoulder|elbow|wrist/.test(j));
    const bad = (x: (typeof rows)[number]) => armIntrusion(x.joints, side) > Math.max(armIntrusion(x.r.joints, side), armIntrusion(x.bMain.joints, side), BEAT_OVERLAP.armClearM)
      || jointViolations(Object.fromEntries(arm.map((j) => [j, x.joints[j]])), FIX_TOL / 2).length > 0;
    if (!rows.some(bad)) continue;
    for (const x of rows) {
      const w = ss((x.tt - t0) / Math.max(1, tR - t0));
      for (const j of arm) {
        eulerToQuat(x.r.joints[j], qr);
        eulerToQuat(x.bMain.joints[j], qb);
        x.joints[j] = quatToEuler(qr.slerp(qb, w)).map((v) => Math.round(v * 1000) / 1000) as Euler;
      }
    }
  }
  const out: CompiledPoseKey[] = [];
  for (const { tt, src, r, bMain, joints } of rows) {
    // (what is still out of range, the trunk's or a crossfade's few degrees, plays projected, as the sampler shows it)
    if (jointViolations(joints, FIX_TOL / 2).length) Object.assign(joints, projectFeasible(joints, FIX_TOL / 2));
    const lift = Math.max(0, bMain.lift);
    const root: RootTransform = { x: r3(r.root.x + bMain.root.x - b0.root.x), y: r3(groundOffset(joints, zero) + lift), z: r3(r.root.z + bMain.root.z - b0.root.z), yaw: r3(r.root.yaw + bMain.root.yaw - b0.root.yaw) };
    const beatIndex = tt <= tR ? kR.beatIndex : keys[iE].beatIndex;
    const k: CompiledPoseKey = src
      ? { ...src, tMs: tt, beatIndex, joints, root, easing: 'linear' }
      : { tMs: tt, beatIndex, joints, root, easing: 'linear', kind: 'pose', ...(tt === tR ? {} : { role: 'blend' as const }) };
    if (lift > 0.0005) k.lift = r3(lift);
    else delete k.lift;
    out.push(k);
  }
  kH.easing = 'linear';
  keys.splice(iH + 1, iE - iH - 1, ...out);
}

/** A foot tap's standing foot stays locked (docs/gen-bench.md "Clearance"): HUMANOID_TAP_LOCK=0 (read at call time) restores the old lock. */
export const tapLockOn = (): boolean => process.env.HUMANOID_TAP_LOCK !== '0';
/** Generic-clip arm clearance (docs/gen-bench.md "Clearance"): HUMANOID_ARM_CLEAR=0 (read at call time) restores the old passes. */
export const clearFeasibleOn = (): boolean => process.env.HUMANOID_ARM_CLEAR !== '0';
export function clearArmPaths(keys: CompiledPoseKey[], opts?: { forwardFirst?: boolean; feasible?: boolean }): void {
  const SIDES = [['l', 'left_arm'], ['r', 'right_arm']] as const;
  // feasible (a generic clip, docs/gen-bench.md "Clearance"): a clearance key is judged as the anatomy pass will play it,
  // projected into the shoulder's cone; the unprojected key cleared the torso, its projection (finalizeKeys) swung the
  // arm back into it (dance_happy@9102: a mirrored elbow_bent raised overhead, the wrist 6-11 cm into the torso)
  const feas = opts?.feasible ? (p: JointPose) => projectFeasible(p, FIX_TOL / 2) : (p: JointPose) => p;
  const zero = { x: 0, y: 0, z: 0, yaw: 0 };
  const inserted = new Set<CompiledPoseKey>();
  const from = new Map<CompiledPoseKey, string>(); // the easing the cleared move had (first key of each run)
  let budget = 32; // max inserted keys per clip
  for (let i = 0; i + 1 < keys.length && budget > 0; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    // (feasible: the halves of a split are re-checked however short: a 40 ms half carried the hand through the hip)
    if (b.tMs - a.tMs < 80 && !(opts?.feasible && (inserted.has(a) || inserted.has(b)) && b.tMs - a.tMs >= 8)) continue;
    // real-motion keys may lie outside the joint limits (a recorded deep bow): blend those without clamping, so the
    // clearance key does not snap the rest of the body to the limits (pose-only clips never take this branch)
    const free = outOfLimits(a.joints) || outOfLimits(b.joints);
    const blend = (x: JointPose, y: JointPose, u: number) => (free ? slerpPose(x, y, u) : blendJoints(x, y, u));
    const mid = blend(a.joints, b.joints, 0.5);
    let fixed: JointPose | undefined;
    for (const [side] of SIDES) {
      const ends = Math.max(armIntrusion(a.joints, side), armIntrusion(b.joints, side));
      // (feasible: checked at eighths: a 137 deg thrust from the hip passed 4-7 cm through the belly between the quarters)
      // (and along the anatomical path the anatomy pass plays it on: round the shoulder's cone, which took a fist pump
      // from a hand across the hip round the back, 9 cm through the torso, where the per-joint blend went round the front)
      const us = opts?.feasible ? [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875] : [0.25, 0.5, 0.75];
      const worst = Math.max(...us.map((u) => armIntrusion(u === 0.5 ? mid : blend(a.joints, b.joints, u), side)), ...(opts?.feasible && !free ? us.map((u) => armIntrusion(anatomicalBlend(a.joints, b.joints, u, 0.5, { detour: true }), side)) : []));
      if (worst <= 0.02 || worst <= ends + 0.01) continue;
      // swing the shoulder outward (abduction: +Z left, -Z right) in small steps until the arm clears. forwardFirst
      // (liveliness pass): first try carrying the arm forward around the body (shoulder flexion, -X in the chest
      // frame) with little abduction, so a return to rest from in front of the body does not flail out sideways
      // feasible: the arm first takes its anatomical in-between (bone directions on the great circle / round the cone,
      // twist through the feasible interval), which raises a bent arm out and up instead of the per-joint slerp's
      // twist swinging the forearm across the belly (and through it, behind the back, on the way overhead)
      const arm = PART_JOINTS[side === 'l' ? 'left_arm' : 'right_arm'];
      const anat = opts?.feasible && !free ? anatomicalBlend(a.joints, b.joints, 0.5, 0.5, { detour: true }) : undefined;
      const base = anat ? { ...(fixed ?? mid), ...Object.fromEntries(arm.map((j) => [j, anat[j]])) } as JointPose : fixed ?? mid;
      const sh = `${side}_shoulder` as const;
      const steps: [number, number][] = opts?.forwardFirst
        ? [...(anat ? [[0, 0]] as [number, number][] : []), [15, 0], [30, 0], [15, 15], [30, 15], [45, 0], [0, 15], [45, 15], [0, 30], [30, 30], [0, 45], [0, 60], ...(anat ? [[60, 15], [60, 30], [75, 30], [45, 45], [30, 60]] as [number, number][] : [])]
        : [[0, 15], [0, 30], [0, 45], [0, 60]];
      for (const [fwdDeg, deg] of steps) {
        const cand = feas({ ...base, [sh]: clampEuler(sh, [base[sh][0] - fwdDeg, base[sh][1], base[sh][2] + (side === 'l' ? deg : -deg)]) });
        if (armIntrusion(cand, side) <= Math.max(0.02, ends)) {
          fixed = cand;
          break;
        }
      }
      // feasible, none of those: the upper arm swung round its own side (its plane of elevation toward the side, a
      // little higher), the twist kept: a hand from behind the back to the front goes round the hip, not through it
      // (the Euler offsets above do not point outward on an arm turned behind the body)
      if (!fixed && anat) {
        const sw = decomposeJoint(sh, base[sh]);
        if (sw) {
          let dp = 90 - sw.plane;
          if (dp > 180) dp -= 360;
          if (dp < -180) dp += 360;
          search: for (const f of [0.33, 0.66, 1]) for (const de of [0, 15, 30]) {
            const cand = feas({ ...base, [sh]: composeJoint(sh, dirFrom(Math.min(150, sw.elev + de), sw.plane + f * dp), sw.twist) });
            if (armIntrusion(cand, side) <= Math.max(0.02, ends)) { fixed = cand; break search; }
          }
        }
      }
    }
    if (!fixed) continue;
    const lerpN = (x: number, y: number) => x + (y - x) * 0.5;
    const lift = lerpN(a.lift ?? 0, b.lift ?? 0);
    const k: CompiledPoseKey = {
      tMs: Math.round((a.tMs + b.tMs) / 2),
      beatIndex: b.beatIndex,
      joints: fixed,
      root: { x: r3(lerpN(a.root.x, b.root.x)), y: r3(groundOffset(fixed, zero) + lift), z: r3(lerpN(a.root.z, b.root.z)), yaw: r3(lerpN(a.root.yaw, b.root.yaw)) },
      easing: a.easing === 'linear' ? 'linear' : 'ease_out',
      kind: b.kind === 'rest' ? 'pose' : b.kind,
      role: 'clear',
      ...(lift ? { lift: r3(lift) } : {}),
    };
    if (!inserted.has(a) && !from.has(a)) from.set(a, a.easing);
    a.easing = a.easing === 'linear' ? 'linear' : 'ease_in';
    keys.splice(i + 1, 0, k);
    inserted.add(k);
    budget--;
    i--; // re-check the first half (a -> k), then k -> b
  }
  if (inserted.size) retimeClearRuns(keys, inserted);
}

/**
 * The clearance as played (generic clips, docs/gen-bench.md "Clearance"; HUMANOID_ARM_CLEAR=0 restores the old clips):
 * after the anatomy pass's via keys and the personality arcs, the clip is sampled (keys only, no lag) between each pair
 * of keys; where an arm goes deeper into the torso than at both ends (2 cm, 1 cm past the ends), a clearance key goes in
 * at the deepest sample: that sample with the upper arm carried forward / out, or swung round its own side (the
 * candidates of clearArmPaths), projected into the joints' range. Up to 12 rounds (each new half is sampled again).
 * The passes before it judge the path they make, but each by its own interpolation (the per-joint blend, the cone's
 * way round, an arc's offset): a thrust from the hip, a fist pump from across the belly and a shrug from behind the back
 * still went 4-10 cm through the torso on the path the sampler plays.
 */
/** Smooth clearance keys (docs/gen-bench.md "Smooth clearance"): HUMANOID_CLEAR_SMOOTH=0 (read at call time) restores the first candidate as a key. */
export const clearSmoothOn = (): boolean => process.env.HUMANOID_CLEAR_SMOOTH !== '0';
const CLEAR_SMOOTH_CANDS = 6;
/** Short key pairs beside a clearance key are sampled too (env HUMANOID_CLEAR_SHORT=0: pairs under 40 ms are not). */
export const clearShortOn = (): boolean => process.env.HUMANOID_CLEAR_SHORT !== '0';
/** An arc needs a segment longer than this (ms): shorter ones are a dense chain's. */
const DENSE_ARC_MS = 130;
/** Slope of a key easing at its start / end (units of the segment's mean). */
function easeSlope(name: string | undefined, end: boolean): number {
  const f = keyEasing(name), h = 1e-3;
  return end ? (1 - f(1 - h)) / h : f(h) / h;
}
export function clearSampledArms(keys: CompiledPoseKey[], tangents?: 'plateau'): number {
  const zero = { x: 0, y: 0, z: 0, yaw: 0 };
  let added = 0;
  for (let round = 0; round < 12; round++) {
    // (a copy: the sampler caches per keys array, and this one is spliced below)
    const plain = { id: '', prompt: '', durationMs: keys[keys.length - 1].tMs, keys: keys.slice(), ...(tangents ? { tangents } : {}) };
    let any = false;
    for (let i = 0; i + 1 < keys.length; i++) {
      const a = keys[i], b = keys[i + 1], dt = b.tMs - a.tMs;
      // (a short pair from a key to a clearance key is sampled too, HUMANOID_CLEAR_SHORT: a hold key and the clearance key
      // 21 ms after it took a hand from behind the back to in front of the belly through the torso; not one between two
      // clearance keys, where splitting again put a shoulder past its limits, story_hands@9101)
      if (dt < 40 && !(clearShortOn() && dt >= 14 && (a.role === 'clear') !== (b.role === 'clear'))) continue;
      let pick: { t: number; side: 'l' | 'r'; j: JointPose; lim: number; over: number } | undefined;
      for (const side of ['l', 'r'] as const) {
        const lim = Math.max(0.02, Math.max(armIntrusion(a.joints, side), armIntrusion(b.joints, side)) + 0.01);
        for (let n = 1; n < 8; n++) {
          const t = a.tMs + (dt * n) / 8;
          const j = sampleClip(plain, t).joints as JointPose;
          const over = armIntrusion(j, side) - lim;
          if (over > 0 && (!pick || over > pick.over)) pick = { t, side, j, lim, over };
        }
      }
      if (!pick) continue;
      // (a short pair only for a deep pass, 2 cm past its ends, from ends near the torso's surface: shallower passes there
      // gave jerks, disgusted@9102, and a hand already 6 cm in at an end a jerk, cat@9101)
      if (dt < 40 && (pick.over <= 0.02 || pick.lim > 0.05)) continue;
      const { side, j, lim } = pick;
      const sh = `${side}_shoulder` as const;
      const cands: JointPose[] = ([[15, 0], [30, 0], [15, 15], [30, 15], [45, 0], [0, 15], [45, 15], [0, 30], [30, 30], [0, 45], [60, 15], [60, 30], [45, 45], [0, 60]] as [number, number][])
        .map(([fwd, deg]) => projectFeasible({ ...j, [sh]: clampEuler(sh, [j[sh][0] - fwd, j[sh][1], j[sh][2] + (side === 'l' ? deg : -deg)]) }, FIX_TOL / 2));
      const sw = decomposeJoint(sh, j[sh]);
      if (sw) {
        let dp = 90 - sw.plane;
        if (dp > 180) dp -= 360;
        if (dp < -180) dp += 360;
        for (const f of [0.33, 0.66, 1]) for (const de of [0, 15, 30]) cands.push(projectFeasible({ ...j, [sh]: composeJoint(sh, dirFrom(Math.min(150, sw.elev + de), sw.plane + f * dp), sw.twist) }, FIX_TOL / 2));
      }
      const other = side === 'l' ? 'r' : 'l';
      const okAt = (c: JointPose) => armIntrusion(c, side) <= lim - 0.01 && armIntrusion(c, other) <= Math.max(0.02, armIntrusion(j, other));
      const smooth = clearSmoothOn();
      const passing = smooth ? cands.filter(okAt).slice(0, CLEAR_SMOOTH_CANDS) : [cands.find(okAt)].filter((c): c is JointPose => !!c);
      if (!passing.length) continue;
      const u = (pick.t - a.tMs) / dt;
      const L = (x: number, y: number) => x + (y - x) * u;
      const lift = L(a.lift ?? 0, b.lift ?? 0);
      const r = sampleClip(plain, pick.t).root;
      const keyOf = (fixed: JointPose, tMs: number): CompiledPoseKey => ({
        tMs, beatIndex: b.beatIndex, joints: fixed,
        root: { x: r3(r.x), y: r3(groundOffset(fixed, zero) + lift), z: r3(r.z), yaw: r3(r.yaw) },
        easing: a.easing === 'linear' ? 'linear' : 'ease_out', kind: b.kind === 'rest' ? 'pose' : b.kind, role: 'clear',
        ...(lift ? { lift: r3(lift) } : {}), ...(a.shoulders || b.shoulders ? { shoulders: a.shoulders ?? b.shoulders } : {}),
      });
      if (!smooth) {
        const k = keyOf(passing[0], Math.round(pick.t));
        if (k.tMs <= a.tMs || k.tMs >= b.tMs) continue;
        a.easing = a.easing === 'linear' ? 'linear' : 'ease_in';
        keys.splice(i + 1, 0, k);
        i++;
        added++;
        any = true;
        continue;
      }
      // smooth (HUMANOID_CLEAR_SMOOTH=0 restores the first candidate as a key at the deepest sample): each candidate is
      // tried as an arc on the segment (the clearance as one sin-shaped offset on the move's own easing: no key, no
      // change to its timing) where the move starts and ends at rest, and as a key at the deepest sample; the one whose
      // hands' peak speed on the path as played (keys, 100 Hz, the segments either side too) is lowest goes in. A key
      // there turned a fast-start release (the anticipation's ease-out) into a Hermite from rest through the key: the
      // same path in less time, the hand at 5-6 m/s
      const w0 = i > 0 ? keys[i - 1].tMs : a.tMs, w1 = i + 2 < keys.length ? keys[i + 2].tMs : b.tMs;
      const peakOf = (ks: CompiledPoseKey[]) => {
        const c = { id: '', prompt: '', durationMs: ks[ks.length - 1].tMs, keys: ks };
        let prev: ReturnType<typeof fk> | undefined, pk = 0;
        for (let t = w0; t <= w1; t += 10) {
          const sm = sampleClip(c, t);
          const w = fk(sm.joints, sm.root);
          if (prev) for (const jw of ['l_wrist', 'r_wrist'] as const) pk = Math.max(pk, 100 * Math.hypot(w[jw][0] - prev[jw][0], w[jw][1] - prev[jw][1], w[jw][2] - prev[jw][2]));
          prev = w;
        }
        return pk;
      };
      const restEnds = !(a.role === 'clear' || b.role === 'clear') && dt > DENSE_ARC_MS && easeSlope(a.easing, false) < 0.05 && easeSlope(a.easing, true) < 0.05;
      const e = keyEasing(a.easing)(u), sinE = Math.sin(Math.PI * e);
      let best: { peak: number; apply: () => void } | undefined;
      for (const c of passing) {
        if (restEnds && sinE > 0.5) {
          // the arc: offset (Euler, per arm joint) so the deepest sample takes the candidate's arm
          const arc: Partial<Record<JointName, Euler>> = { ...(a.arc ?? {}) };
          for (const jn of PART_JOINTS[side === 'l' ? 'left_arm' : 'right_arm']) {
            const dEu = [0, 1, 2].map((x) => { let v = c[jn][x] - j[jn][x]; while (v > 180) v -= 360; while (v < -180) v += 360; return v / sinE; }) as Euler;
            const o = arc[jn] ?? [0, 0, 0];
            arc[jn] = [r3(o[0] + dEu[0]), r3(o[1] + dEu[1]), r3(o[2] + dEu[2])];
          }
          const a2 = { ...a, arc };
          const ks = keys.slice(); ks[i] = a2;
          const seg = { id: '', prompt: '', durationMs: ks[ks.length - 1].tMs, keys: ks };
          let ok = true;
          for (let n = 1; n < 16 && ok; n++) {
            const sj = sampleClip(seg, a.tMs + (dt * n) / 16).joints as JointPose;
            const s0 = sampleClip(plain, a.tMs + (dt * n) / 16).joints as JointPose;
            if (armIntrusion(sj, side) > Math.max(lim - 0.01, Math.min(lim, armIntrusion(s0, side))) || armIntrusion(sj, other) > Math.max(0.02, armIntrusion(s0, other) + 0.005) || maxViolation(sj, 0) > maxViolation(s0, 0) + 3) ok = false;
          }
          if (ok) {
            const pk = peakOf(ks);
            if (!best || pk < best.peak - 0.05) best = { peak: pk, apply: () => { a.arc = arc; } };
          }
        }
        const k = keyOf(c, Math.round(pick.t));
        if (k.tMs <= a.tMs || k.tMs >= b.tMs) continue;
        const ks = keys.slice(); ks.splice(i + 1, 0, k);
        const pk = peakOf(ks);
        if (!best || pk < best.peak - 0.05) best = { peak: pk, apply: () => { a.easing = a.easing === 'linear' ? 'linear' : 'ease_in'; keys.splice(i + 1, 0, k); i++; } };
      }
      if (!best) continue;
      best.apply();
      added++;
      any = true;
    }
    if (!any) break;
  }
  return added;
}

/** Gait arm clearance (generic clips, docs/gen-bench.md "Smooth clearance"): HUMANOID_GAIT_CLEAR=0 (read at call time) restores the frames as planned. */
export const gaitClearOn = (): boolean => process.env.HUMANOID_GAIT_CLEAR !== '0';
/** A generic clip's planted moves blend the arms on the anatomical path (floorreach.ts plantedMove armPath); off with HUMANOID_PLANTED_ARMS=0. */
export const plantedArmsOn = (): boolean => process.env.HUMANOID_PLANTED_ARMS !== '0';
/**
 * A generic clip's real-motion segments (whole-body and partial) play recorded arms raw, which no clearance pass saw
 * (they judge key pairs 40 ms and longer apart, real frames are 33 ms): present_bounce@9101's recorded bounce carried
 * the elbow of a custom forearm pose 6 cm into the torso. The segment's frames after key `i0` (the beat's start) get the
 * gait's arm clearance (clearGaitArms), eased in from that key. Off with HUMANOID_REAL_CLEAR=0.
 */
export const realClearOn = (): boolean => process.env.HUMANOID_REAL_CLEAR !== '0';
/** A generic clip's held cycles (a sway, a wave) get the same clearance over their keys (concert_sway@9102: a sway on a
 *  custom bent-elbow pose took the wrist 3.5 cm into the torso at its keys). Off with HUMANOID_CYCLE_CLEAR=0. */
export const cycleClearOn = (): boolean => process.env.HUMANOID_CYCLE_CLEAR !== '0';
function clearRealArms(keys: CompiledPoseKey[], i0: number, role: 'real' | 'cycle' = 'real'): void {
  if (i0 < 0) return;
  let i1 = i0 + 1;
  while (i1 < keys.length && keys[i1].role === role) i1++;
  if (i1 - i0 < 4) return;
  const fr = keys.slice(i0, i1).map((k) => ({ tMs: k.tMs, joints: k.joints }));
  if (!clearGaitArms(fr, keys[i0].joints, { fixedFirst: true, fromStart: true })) return;
  for (let k = 1; k < fr.length; k++) keys[i0 + k].joints = fr[k].joints;
}
/** A generic physical jump's frames get the gait's arm clearance (from the beat's start); off with HUMANOID_JUMP_CLEAR=0. */
export const jumpClearOn = (): boolean => process.env.HUMANOID_JUMP_CLEAR !== '0';
/**
 * A gait's frames are dense (40 ms), so the clearance passes, which judge key pairs 40-80 ms apart and longer, never see
 * an arm that the gait's upper-body blend carries through the torso: surprised_run's run came out of an arm swung back
 * and across ("swing the left arm back", the turn before), and the blend to the run's arm took the bent forearm 8-11 cm
 * through the belly. Where a gait frame's arm goes deeper into the torso than at both ends (2 cm, 1 cm past the ends),
 * the shoulder is turned out of it as one smooth offset: the turn that clears the deepest frame (the candidates of
 * clearSampledArms: carried forward / out, or round its own side, projected), faded in and out over the frames that
 * intrude (held over them) and eased in and out over 160 ms either side on a smoothstep (zero speed at its ends), so the
 * arm's velocity has no key's kink. Each round clears the deepest frame, making no frame deeper; up to 5 rounds per side.
 * Returns the number of offsets applied.
 */
export function clearGaitArms(frames: { tMs: number; joints: JointPose }[], start: JointPose, opts?: { fixedFirst?: boolean; fromStart?: boolean }): number {
  if (frames.length < 3) return 0;
  /** (a jump's frames, JUMP_CLEAR: the first frame is the key the move starts from, never offset; the ease-in starts there) */
  const tFirst = opts?.fixedFirst ? frames[0].tMs : 0;
  let applied = 0;
  for (const side of ['l', 'r'] as const) {
    const sh = `${side}_shoulder` as const;
    const ends = Math.max(armIntrusion(start, side), armIntrusion(frames[frames.length - 1].joints, side));
    const lim = Math.max(0.02, ends + 0.01);
    for (let round = 0; round < GAIT_CLEAR_ROUNDS; round++) {
      const depth = frames.map((f) => armIntrusion(f.joints, side));
      let w = -1;
      depth.forEach((d, k) => { if (d > lim && (w < 0 || d > depth[w])) w = k; });
      if (w < 0) break;
      let a = w, b = w;
      // (fromStart, a real segment that starts from a pose already in the torso a little: the frames past the limit
      // only, eased in from the segment's first frame)
      const edge = opts?.fromStart ? lim : lim - 0.03;
      while (a > (opts?.fixedFirst ? 1 : 0) && depth[a - 1] > edge) a--;
      while (b + 1 < frames.length - 1 && depth[b + 1] > edge) b++;
      // (the offset is held over the frames that intrude, eased in and out over the pad either side)
      const pa = frames[a].tMs, pb = frames[b].tMs, ta = opts?.fromStart ? tFirst : Math.max(tFirst, pa - GAIT_CLEAR_PAD_MS), tb = Math.min(frames[frames.length - 1].tMs, pb + GAIT_CLEAR_PAD_MS);
      if (tb - pb < 40 || pa - ta < 40) break;
      const bump = (t: number) => (t <= ta || t >= tb ? 0 : t < pa ? ssC((t - ta) / (pa - ta)) : t <= pb ? 1 : ssC((tb - t) / (tb - pb)));
      const j = frames[w].joints;
      const cands: Euler[] = ([[15, 0], [30, 0], [15, 15], [30, 15], [45, 0], [0, 15], [45, 15], [0, 30], [30, 30], [0, 45], [60, 15], [60, 30], [45, 45], [0, 60]] as [number, number][])
        .map(([fwd, deg]) => projectFeasible({ ...j, [sh]: clampEuler(sh, [j[sh][0] - fwd, j[sh][1], j[sh][2] + (side === 'l' ? deg : -deg)]) }, FIX_TOL / 2)[sh]);
      const sw = decomposeJoint(sh, j[sh]);
      if (sw) {
        let dp = 90 - sw.plane;
        if (dp > 180) dp -= 360;
        if (dp < -180) dp += 360;
        for (const f of [0.33, 0.66, 1]) for (const de of [0, 15, 30]) cands.push(projectFeasible({ ...j, [sh]: composeJoint(sh, dirFrom(Math.min(150, sw.elev + de), sw.plane + f * dp), sw.twist) }, FIX_TOL / 2)[sh]);
      }
      const q0 = eulerToQuat(j[sh], new Quaternion()).invert();
      const qc = new Quaternion(), qf = new Quaternion(), qo = new Quaternion(), id = new Quaternion();
      let done = false;
      for (const c of cands) {
        const delta = eulerToQuat(c, qc).multiply(q0);
        const next = frames.map((f) => {
          const k = bump(f.tMs);
          if (!(k > 0)) return f.joints;
          qo.copy(id).slerp(delta, k);
          return { ...f.joints, [sh]: clampEuler(sh, quatToEuler(qo.multiply(eulerToQuat(f.joints[sh], qf)))) } as JointPose;
        });
        const other = side === 'l' ? 'r' : 'l';
        // (the deepest frame cleared, no frame deeper than it was or than the limit, the other arm and the range kept;
        // the next round takes the next deepest)
        const ok = armIntrusion(next[w], side) <= lim - 0.01 && next.every((p, k) => (p === frames[k].joints) || (armIntrusion(p, side) <= Math.max(lim, depth[k]) && armIntrusion(p, other) <= Math.max(0.02, armIntrusion(frames[k].joints, other)) && maxViolation(p, 0) <= maxViolation(frames[k].joints, 0) + 2));
        if (!ok) continue;
        next.forEach((p, k) => { frames[k].joints = p; });
        applied++;
        done = true;
        break;
      }
      if (!done) break;
    }
  }
  return applied;
}
const GAIT_CLEAR_PAD_MS = 160;
const GAIT_CLEAR_ROUNDS = 5;
const ssC = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

/**
 * One continuous move through the clearance keys (docs/jitter.md). Each split put its key at the time midpoint with
 * ease_in / ease_out halves, and re-splitting a half chained ease_out into ease_out: the speed fell to zero at a key in
 * mid-move, or jumped (the arm swing of a jump changed speed by ~2000 deg/s in one frame). The keys of a run are
 * re-timed in proportion to the arm path length (largest arm-joint rotation) so every segment has the same mean speed; the
 * sampler interpolates segments touching a clear key C1 (sample.ts smoothSeg), so each joint keeps its own speed.
 */
function retimeClearRuns(keys: CompiledPoseKey[], inserted: Set<CompiledPoseKey>): void {
  for (let i = 0; i < keys.length; i++) {
    if (!inserted.has(keys[i + 1]) || inserted.has(keys[i])) continue;
    let j = i + 1;
    while (j < keys.length && inserted.has(keys[j])) j++;
    if (j >= keys.length) break;
    const run = keys.slice(i, j + 1); // a, c1..cm, b
    if (run[0].easing === 'linear') { i = j - 1; continue; } // dense chains: the sampler interpolates them C1
    const d = run.slice(1).map((k, n) => poseDistance(run[n].joints, k.joints));
    const total = d.reduce((x, y) => x + y, 0);
    const t0 = run[0].tMs, t1 = run[run.length - 1].tMs;
    if (total > 1e-6) {
      let acc = 0;
      for (let n = 1; n < run.length - 1; n++) {
        acc += d[n - 1];
        const lo = run[n - 1].tMs + 20, hi = t1 - 20 * (run.length - 1 - n);
        run[n].tMs = Math.round(Math.min(hi, Math.max(lo, t0 + ((t1 - t0) * acc) / total)));
        const f = (run[n].tMs - t0) / Math.max(1, t1 - t0);
        const a = run[0].root, b = run[run.length - 1].root;
        run[n].root = { x: r3(a.x + (b.x - a.x) * f), y: run[n].root.y, z: r3(a.z + (b.z - a.z) * f), yaw: r3(a.yaw + (b.yaw - a.yaw) * f) };
      }
    }
    const m = run.length - 1; // segments
    for (let n = 0; n < m; n++) run[n].easing = m === 1 ? 'ease_in_out' : n === 0 ? (m === 2 ? 'ease_in' : PATH_EASING.first) : n === m - 1 ? (m === 2 ? 'ease_out' : PATH_EASING.last) : 'linear';
    i = j - 1;
  }
}

/** Path-length proxy for timing (rad): the arm joints' largest rotation between two poses (the clearance is an arm path). */
function poseDistance(a: JointPose, b: JointPose): number {
  let s = 0;
  const qa = new Quaternion(), qb = new Quaternion();
  for (const j of ['l_shoulder', 'r_shoulder', 'l_elbow', 'r_elbow'] as const) {
    eulerToQuat(a[j], qa);
    eulerToQuat(b[j], qb);
    s = Math.max(s, 2 * Math.acos(Math.min(1, Math.abs(qa.dot(qb)))));
  }
  return s;
}

/** Transition-time range (ms) used to scale overlap delays (clamped median of the clip's beat transitions). */
export const OVERLAP_REF_MS: [number, number] = [300, 700];
/** Minimum still time after the most delayed joint lands, before the clip ends. */
export const OVERLAP_SETTLE_MS = 60;
export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
/**
 * Lagged arms leave the swept path the keys were checked on (clearArmPaths routes an arm around the body by abducting
 * the shoulder mid-segment, which only works if the elbow/wrist arrive in step with it). Scan the clip every
 * OVERLAP_SCAN_MS and, per arm, back its lag off (x1 -> 1/2 -> 1/4 -> 0) until it never intrudes into the torso/head
 * deeper than the lag-free path does at the same moment. Mutates `lagMs`.
 */
export function guardLaggedArms(keys: CompiledPoseKey[], lagMs: Partial<Record<JointName, number>>, tight = false, tangents?: 'plateau'): void {
  // (tight, a generic clip's clearance, docs/gen-bench.md "Clearance": the lag may not take the arm into the torso at all
  // where the unlagged path stays out of it; at 2 cm a shrug's lagged wrist went 5 cm into it by the judge's measure)
  const floor = tight ? 0 : 0.02;
  const end = keys[keys.length - 1].tMs;
  const plain = { id: '', prompt: '', durationMs: end, keys, ...(tangents ? { tangents } : {}) };
  const base: number[][] = [[], []];
  const sides = ['l', 'r'] as const;
  for (let t = 0, n = 0; t <= end; t += OVERLAP_SCAN_MS, n++) {
    const j = sampleClip(plain, t).joints;
    base[0][n] = armIntrusion(j, 'l');
    base[1][n] = armIntrusion(j, 'r');
  }
  sides.forEach((side, si) => {
    const arm = PART_JOINTS[side === 'l' ? 'left_arm' : 'right_arm'];
    const full = arm.map((j) => lagMs[j] ?? 0);
    for (const f of [1, 0.5, 0.25, 0]) {
      arm.forEach((j, k) => { if (full[k]) lagMs[j] = Math.round(full[k] * f); });
      if (f === 0) break;
      const clip = { ...plain, lagMs };
      let ok = true;
      for (let t = 0, n = 0; ok && t <= end; t += OVERLAP_SCAN_MS, n++) {
        if (armIntrusion(sampleClip(clip, t).joints, side) > Math.max(floor, base[si][n] + 0.01)) ok = false;
      }
      if (ok) break;
    }
    for (const j of arm) if (lagMs[j] === 0) delete lagMs[j];
  });
  // (tight, HUMANOID_TRUNK_LAG=0 restores it: the trunk's own lag moves the torso under an arm that has none: a hand
  // bent close in front stayed where the keys put it while the chest, 48 ms late, leant into it, 5 cm into the torso;
  // present_bounce@9102. The trunk's lag backs off the same way when the arms' could not keep them out)
  if (!tight || !trunkLagOn()) return;
  const trunk = TRUNK_LAG.filter((j) => (lagMs[j] ?? 0) > 0);
  if (!trunk.length) return;
  const clear = () => {
    const clip = { ...plain, lagMs };
    for (let t = 0, n = 0; t <= end; t += OVERLAP_SCAN_MS, n++) {
      const j = sampleClip(clip, t).joints;
      if (armIntrusion(j, 'l') > Math.max(floor, base[0][n] + 0.01) || armIntrusion(j, 'r') > Math.max(floor, base[1][n] + 0.01)) return false;
    }
    return true;
  };
  if (clear()) return;
  const full = trunk.map((j) => lagMs[j]!);
  for (const f of [0.5, 0.25, 0]) {
    trunk.forEach((j, k) => { lagMs[j] = Math.round(full[k] * f); });
    if (f === 0 || clear()) break;
  }
  for (const j of trunk) if (lagMs[j] === 0) delete lagMs[j];
}
/** The trunk's lag backs off too where the arms' could not keep them out of the torso (guardLaggedArms, tight). */
export const trunkLagOn = (): boolean => process.env.HUMANOID_TRUNK_LAG !== '0';
const TRUNK_LAG: readonly JointName[] = ['spine', 'chest', 'neck', 'head'];
const OVERLAP_SCAN_MS = 20;

function sameJoints(a: JointPose, b: JointPose): boolean {
  return JOINTS.every((j) => a[j][0] === b[j][0] && a[j][1] === b[j][1] && a[j][2] === b[j][2]);
}

/**
 * Shoulder elevation per key (PoseKey.shoulders; skeleton.ts shoulderOffset). An arm pose that lifts the shoulder girdle
 * (LibraryPose.shoulderLift: the shrug) cannot do it with joint angles (no clavicle joint), so each key of a beat that
 * plays one gets the lift, scaled by how close the key's arm actually is to that pose: the anticipation, the return to
 * rest, a clearance via key and the final settle after a return all fall off by themselves (full within 25 deg of the
 * pose's shoulder / elbow, none past 60 deg). Clips without such a pose: untouched.
 */
export function addShoulderLift(keys: CompiledPoseKey[], beats: readonly BeatDecision[], effective: readonly Record<BodyPart, string>[]): void {
  const byBeat = new Map<number, [LibraryPose | undefined, LibraryPose | undefined]>();
  beats.forEach((b, i) => {
    const lib = (part: BodyPart) => { const p = getPose(part, effective[i]?.[part] ?? ''); return p?.shoulderLift ? p : undefined; };
    const pair: [LibraryPose | undefined, LibraryPose | undefined] = [lib('left_arm'), lib('right_arm')];
    if (pair[0] || pair[1]) byBeat.set(b.beatIndex, pair);
  });
  if (!byBeat.size) return;
  const ss = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
  const qa = new Quaternion(), qb = new Quaternion();
  const ang = (a: Euler, b: Euler) => { eulerToQuat(a, qa); eulerToQuat(b, qb); return (2 * Math.acos(Math.min(1, Math.abs(qa.dot(qb))))) / DEG_RAD; };
  for (const k of keys) {
    const pair = byBeat.get(k.beatIndex);
    if (!pair) continue;
    const lift = (['l', 'r'] as const).map((s, i) => {
      const p = pair[i];
      if (!p) return 0;
      const sh = `${s}_shoulder` as const, el = `${s}_elbow` as const;
      const d = Math.max(ang(k.joints[sh], p.joints[sh] ?? [0, 0, 0]), Math.abs(k.joints[el][0] - (p.joints[el]?.[0] ?? 0)));
      return Math.round(p.shoulderLift! * (1 - ss((d - 25) / 35)) * 1e4) / 1e4;
    }) as [number, number];
    if (lift[0] > 0 || lift[1] > 0) k.shoulders = lift;
  }
}
const DEG_RAD = Math.PI / 180;

export function compileClip(decision: SequenceDecision): CompiledClip {
  return compileClipDetailed(decision).clip;
}

/**
 * Where the trunk keeps its keyed timing under PartTime (sample.ts): dance runs, real-motion windows, cycling holds
 * (a nod, a sway, a bounce: their period is the move) and any span where a hand is near the floor (it is planted or
 * picking something up there; a trunk that lands late would slide it). Merged, sorted [t0, t1] ms.
 */
export function partTimeOff(keys: CompiledPoseKey[], dance: [number, number][], real: { t0: number; t1: number }[]): [number, number][] {
  const w: [number, number][] = [...dance.map(([a, b]) => [a, b] as [number, number]), ...real.map((r) => [r.t0, r.t1] as [number, number])];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const cyc = k.role === 'cycle' || k.role === 'dance' || k.role === 'real';
    const p = cyc ? undefined : fk(k.joints, k.root);
    const floor = !!p && Math.min(p.l_wrist[1], p.r_wrist[1]) < 0.25;
    if (cyc || floor) w.push([i > 0 ? keys[i - 1].tMs : k.tMs, i + 1 < keys.length ? keys[i + 1].tMs : k.tMs]);
  }
  w.sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const x of w) { const l = out[out.length - 1]; if (l && x[0] <= l[1]) l[1] = Math.max(l[1], x[1]); else out.push([Math.round(x[0]), Math.round(x[1])]); }
  return out;
}
