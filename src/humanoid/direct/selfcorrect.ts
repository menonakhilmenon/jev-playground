// Visual self-correction loop (docs/selfcorrect.md): the decision model SEES the rendered animation, checks it against
// the director's script (and the user's feedback), and corrects it at the cheapest level that can fix each mismatch.
//
//   VERIFY (per round)
//     1. Key moments: per beat the arrival of its key pose (+ the B phase of a pose-pair cycle).
//     2. Frames: our own renderer (front 3/4 + side view at the key moment, + the B phase), one Decisions call per beat
//        (in parallel) with predicate questions comparing the frames to the SCRIPT and the FEEDBACK:
//          part_{part}   "does the right arm match 'raise the right arm straight overhead'?"
//          feat_{part}   a concrete phrase from the target angles: "is the right arm raised straight up overhead?"
//          natural       "does the pose look natural and physically stable?"
//          ending        last beat: "does it look like a natural, settled ending?"
//          feedback      with user feedback: "does this beat satisfy the feedback (or is it not about this beat)?"
//          cycle         pose-pair beats: "does it visibly alternate between two positions?"
//        plus an optional contact-sheet call (g_prompt / g_feedback) when there is feedback.
//     3. Angles (no extraction: we know the exact pose): the Decisions API answers the imagekeys angle-bin questions
//        about each part's TEXT direction (custom-pose.ts), probability-weighted to continuous target angles, and the
//        sampled clip joints are measured against them per bone (angle_{part}, weighted by the target's confidence).
//     -> per beat, per part mismatches with severity and evidence (aggregateMismatches).
//   CORRECT (one Decisions call picks the level per mismatch; failed options are excluded next round)
//     repick     re-ask that part's pose choice with the mismatch noted, excluding the failed picks (or, when the
//                library pose itself matches and only the beat's intensity shrank it: the same pose at full size)
//     custom     joint angles from the target angle bins (custom-pose.ts): clamped, self-collision guarded
//     reference  signature poses / dance moves: the image model redraws OUR mannequin render in the pose, the pose
//                is extracted (hybrid MediaPipe + bins when available) and used as a custom pose (cached by text)
//     cycle      the direction is a rhythmic alternation (the gallop): the decision model picks which parts alternate,
//                both phases' angles, the cycle count, tempo and bounce -> BeatDecision.alternate (cycles.ts)
//     script     structural problems: the ScriptReviser gets the frames (contact sheet + per-beat frames) and the
//                mismatch list, then the plan is re-staged (kept beats keep their decisions)
//     keep       the mismatch is not real
//   GUARD: changed beats are re-verified; a correction is kept only if its beat's score goes up (per beat), a script
//   revision only if the clip score goes up; unaffected beats stay byte-identical. Loop until every check passes or
//   N rounds; the best version is returned.
import { callDecisions, type CallOptions, type DecisionAnswer, type DecisionQuestion, type DecisionsRequest } from '../../decide/client.js';
import { BODY_PARTS, type AlternateSpec, type BeatDecision, type BeatScript, type BodyPart, type CustomPartPose, type HumanoidClip, type JointName, type SequenceDecision, type Euler } from '../types.js';
import { compileClip, composePose, type CompiledClip, type CompiledPoseKey } from '../compile.js';
import { getPose, registerCustomPose, resolvePoses } from '../poses.js';
import { sampleClip, sampleTrace } from '../sample.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../judge/checks.js';
import { judgeRealism, realismPerBeat } from '../realism/index.js';
import { restJoints, type JointPose } from '../skeleton.js';
import { ALT_BOUNCES, ALT_COUNTS, ALT_TEMPOS, alternateBTimes, alternateKeysToB, normalizeAlternate } from '../cycles.js';
import {
  MIN_ANGLE_CONFIDENCE, makeCustomPose, measureParams, partAngleError, partPhrase, partTargetFromAnswers, solvePart, textParamQuestions,
  type PartTarget,
} from '../custom-pose.js';
import { buildOptionSets, PART_LABEL, type PoseOption } from './options.js';
import { rulesBeatDecision } from './rules.js';
import { HUMANOID_PREAMBLE } from './questions.js';
import { formatScript, isHoldDirection } from './script.js';
import { decisionFingerprint, mergeRestaged, stableJson, type ScriptReviser } from './revise.js';
import type { BeatPlan } from '../types.js';
import { planAnchor, type MoveCard, type PlanAnchor } from '../anchor/types.js';
import { keyPose } from '../anchor/card.js';
import { cardStagedParts, stageCard } from '../anchor/stage.js';
import { MOVE_REFERENCE_PASS } from '../judge/reference.js';
import { cycleAllowed, engineBinding, type EngineBinding } from '../engine-bound.js';
import { legCycleOf } from '../legcycle.js';
import { THROW_STAGING, throwBeatsOf, throwParts } from '../throw.js';
import { SPIN_STAGING, spinBeatsOf, spinParts } from '../spin.js';
import { FLOOR_REACH, floorBeatsOf, floorParts } from '../floorreach.js';
import { EFFORT_STAGING, effortBeatsOf, effortParts } from '../effort.js';
import { chairParts, chairRunOf } from '../chair.js';
import { CARRY_STAGING, carryBeatsOf, carryParts } from '../carry.js';
import { handLookParts, handLookRunOf } from '../handlook.js';
import { clapParts, clapRunOf } from '../clap.js';
import { boxParts, boxRunOf } from '../box.js';
import { stairParts, stairRunOf } from '../stairs.js';
import { instrumentBlockedByCard, instrumentParts, instrumentRunOf } from '../instrument.js';
import { toolBlockedByCard, toolParts, toolRunOf } from '../tool.js';
import { swimParts, swimRunOf } from '../swim.js';
import { hopParts, hopRunOf } from '../hop.js';
import { groomParts, groomRunOf } from '../groom.js';
import { ballParts, ballRunOf } from '../ball.js';
import { greetParts, greetRunOf } from '../greet.js';
import { doorParts, doorRunOf } from '../door.js';
import { marchParts, marchRunOf } from '../march.js';
import { prayParts, prayRunOf } from '../pray.js';
import { gymParts, gymRunOf } from '../gym.js';
import { tableParts, tableRunOf } from '../table.js';
import { choreParts, choreRunOf } from '../chores.js';
import { phoneParts, phoneRunOf } from '../phone.js';
import { handToolParts, handToolRunOf } from '../handtool.js';
import { fishBowParts, fishBowRunOf } from '../fishbow.js';
import { boardParts, boardRunOf } from '../board.js';
import { rideRunOf } from '../ride.js';
import { mountRunOf } from '../mount.js';
import { reactParts, reactRunOf } from '../react.js';
import { jyParts, jyRunOf } from '../jugyoga.js';
import { fwParts, fwRunOf } from '../fencebowl.js';
import { flwParts, flwRunOf } from '../floorwall.js';
import { flowParts, flowRunOf } from '../flow.js';
import { mlbParts, mlbRunOf } from '../mlb.js';
import { swingParts, swingRunOf } from '../swing.js';
import { fallRunOf } from '../fall.js';
import { acroRunOf } from '../acro.js';

// ---------------- report types (shared with the dashboard) ----------------
export type SCCheckKind = 'part' | 'feature' | 'angle' | 'intent' | 'natural' | 'ending' | 'feedback' | 'cycle' | 'prompt' | 'move';
export interface SCCheck {
  id: string;
  kind: SCCheckKind;
  part?: BodyPart;
  /** Human-readable question. */
  label: string;
  /** P(pass) 0..1 (angle checks: the angle score). */
  p: number;
  pass: boolean;
  /** Weight in the beat score. */
  weight: number;
  detail?: string;
}
export interface SCBeatVerify {
  beat: number;
  /** Key-moment times (ms): key pose, then the B phase of a cycle when present. */
  times: number[];
  /** Frame URLs (front 3/4 key, + B phase) when the host saves them. */
  frames?: string[];
  checks: SCCheck[];
  score: number;
  /** Identity of what was verified (decision + effective poses + direction + feedback): equal => results reusable. */
  fingerprint: string;
  /** Measured phrase per active part ("right arm pointing forward at shoulder height"). */
  measured?: Partial<Record<BodyPart, string>>;
  reused?: boolean;
  /** P(the beat's action is a rhythmic repeated movement): gates the cycle level (not scored). */
  rhythmic?: number;
}
/** 'poses' = a real-motion beat staged from poses instead (segment fallback, before the rounds; docs/defaults.md). */
export type SCLevel = 'repick' | 'custom' | 'reference' | 'cycle' | 'script' | 'keep' | 'poses';
export const SC_LEVELS: SCLevel[] = ['repick', 'custom', 'reference', 'cycle', 'script', 'keep', 'poses'];
export interface SCMismatch {
  beat: number;
  /** Absent = a beat-level problem (naturalness, ending, feedback, cycle). */
  part?: BodyPart;
  kind: 'part' | 'intent' | 'natural' | 'ending' | 'feedback' | 'cycle' | 'move';
  /** 1 - combined pass probability. */
  severity: number;
  checks: string[];
  evidence: string;
}
export interface SCCorrection {
  round: number;
  beat: number;
  part?: BodyPart;
  level: SCLevel;
  from?: string;
  to?: string;
  reason: string;
  /** P of the chosen level. */
  p?: number;
  accepted?: boolean;
  scoreBefore?: number;
  scoreAfter?: number;
  /** Reference image URL (level reference). */
  image?: string;
}
export interface SCRound {
  n: number;
  score: number;
  beats: SCBeatVerify[];
  global: SCCheck[];
  corrections: SCCorrection[];
  /** initial = the verify of the input; all / partial / none = which corrections the guard kept. */
  accepted: 'initial' | 'all' | 'partial' | 'none';
  allPass: boolean;
  latencyMs: { correct: number; capture: number; verify: number; total: number };
  costUsd: number;
}
export interface SelfCorrectReport {
  rounds: SCRound[];
  initialScore: number;
  finalScore: number;
  /** Round whose version was returned. */
  bestRound: number;
  converged: boolean;
  stopReason: string;
  levels: Record<SCLevel, number>;
  /** Accepted corrections per level. */
  acceptedLevels: Record<SCLevel, number>;
  latencyMs: number;
  costUsd: number;
  feedback?: string;
  /** Check pass counts before / after. */
  checks: { before: { pass: number; total: number }; after: { pass: number; total: number } };
  /** The verify of the returned version (accepted beats' checks). */
  final: { beats: SCBeatVerify[]; global: SCCheck[] };
  /** Verified against this move card (docs/anchor.md), when the prompt names a known move. */
  card?: { id: string; name: string };
}

// ---------------- pure: scoring, aggregation, guard ----------------
export const PASS = 0.5;
export const CHECK_WEIGHT: Record<SCCheckKind, number> = { part: 1, feature: 0.7, angle: 0.8, intent: 1.2, natural: 0.5, ending: 0.8, feedback: 1.2, cycle: 0.8, prompt: 1, move: 1.4 };
/**
 * Beat-level checks become mismatches only below these (the naturalness predicate sits at 0.3-0.5 on most stylised
 * poses, so it only flags clear problems; the others use PASS).
 */
export const MISMATCH_BELOW: Partial<Record<SCCheckKind, number>> = { natural: 0.3, ending: 0.4 };

export function weightedScore(checks: Pick<SCCheck, 'p' | 'weight'>[]): number {
  const w = checks.reduce((a, c) => a + c.weight, 0);
  return w > 0 ? checks.reduce((a, c) => a + c.weight * c.p, 0) / w : 1;
}
/** Clip score: mean beat score, blended with the global (contact-sheet) checks when present. */
export function clipScore(beats: Pick<SCBeatVerify, 'score'>[], global: Pick<SCCheck, 'p' | 'weight'>[] = []): number {
  const b = beats.length ? beats.reduce((a, x) => a + x.score, 0) / beats.length : 1;
  return global.length ? 0.75 * b + 0.25 * weightedScore(global) : b;
}
export const allChecksPass = (beats: Pick<SCBeatVerify, 'checks'>[], global: Pick<SCCheck, 'pass'>[] = []) =>
  beats.every((b) => b.checks.every((c) => c.pass)) && global.every((c) => c.pass);
export const checkCounts = (beats: Pick<SCBeatVerify, 'checks'>[], global: Pick<SCCheck, 'pass'>[] = []) => {
  const all = [...beats.flatMap((b) => b.checks), ...global];
  return { pass: all.filter((c) => c.pass).length, total: all.length };
};

/** Per part: the weighted pass probability of its part / feature / angle checks. */
export function partVerdicts(b: Pick<SCBeatVerify, 'checks'>): { part: BodyPart; p: number; checks: SCCheck[] }[] {
  const out: { part: BodyPart; p: number; checks: SCCheck[] }[] = [];
  for (const part of BODY_PARTS) {
    const cs = b.checks.filter((c) => c.part === part && (c.kind === 'part' || c.kind === 'feature' || c.kind === 'angle'));
    if (cs.length) out.push({ part, p: weightedScore(cs), checks: cs });
  }
  return out;
}

/**
 * Mismatch list: a part whose combined checks fall below PASS, and every failing beat-level check (naturalness,
 * ending, feedback, cycle). A failing part check inside a part that passes overall is not a mismatch (the other
 * evidence outweighs it). Sorted by severity. Pure.
 */
export function aggregateMismatches(beats: Pick<SCBeatVerify, 'beat' | 'checks'>[], threshold = PASS): SCMismatch[] {
  const out: SCMismatch[] = [];
  for (const b of beats) {
    for (const v of partVerdicts(b)) {
      if (v.p >= threshold) continue;
      out.push({ beat: b.beat, part: v.part, kind: 'part', severity: 1 - v.p, checks: v.checks.map((c) => c.id), evidence: v.checks.filter((c) => !c.pass).map((c) => `${c.label} -> ${c.kind === 'angle' ? c.detail : `no (${c.p.toFixed(2)})`}`).join('; ') });
    }
    for (const c of b.checks) {
      if (c.pass || c.part) continue;
      if ((c.kind === 'intent' || c.kind === 'natural' || c.kind === 'ending' || c.kind === 'feedback' || c.kind === 'cycle' || c.kind === 'move') && c.p < (MISMATCH_BELOW[c.kind] ?? threshold)) {
        const evidence = c.kind === 'move'
          ? `${c.label} -> no (${c.p.toFixed(2)}): the frame does not show the REAL move's key pose as the move card describes it${c.detail ? ` (${c.detail})` : ''}`
          : c.kind === 'cycle'
          ? `the repeated move does not read: its two phases look almost the same (${c.p.toFixed(2)}); the alternation should be BIGGER and clearer, not removed`
          : c.kind === 'intent'
            ? `${c.label} -> no (${c.p.toFixed(2)}): the directions may be followed, yet the frame does not read as this action (a wrong or vague direction, or a signature pose the library cannot express)`
            : `${c.label} -> no (${c.p.toFixed(2)})`;
        out.push({ beat: b.beat, kind: c.kind as SCMismatch['kind'], severity: 1 - c.p, checks: [c.id], evidence });
      }
    }
  }
  return out.sort((a, b) => b.severity - a.severity);
}

export const GUARD_EPS = 0.02;
/** Per-beat guard: a changed beat is accepted only if its score rose by more than eps. Pure. */
export function guardBeats(before: Map<number, number>, after: Map<number, number>, changed: number[], eps = GUARD_EPS): { accepted: number[]; rejected: number[] } {
  const accepted: number[] = [], rejected: number[] = [];
  for (const j of changed) ((after.get(j) ?? -1) > (before.get(j) ?? 0) + eps ? accepted : rejected).push(j);
  return { accepted, rejected };
}
/** Whole-clip guard (script rounds, global checks): never accept a version that does not raise the score. */
export const acceptClip = (bestScore: number, candScore: number, eps = GUARD_EPS) => candScore > bestScore + eps;

/** best with the accepted beats taken from cand (same beat indices); everything else verbatim from best. Pure. */
export function mergeAccepted(best: SequenceDecision, cand: SequenceDecision, accepted: number[]): SequenceDecision {
  const acc = new Set(accepted);
  const beats = best.beats.map((b) => (acc.has(b.beatIndex) ? clone(cand.beats.find((c) => c.beatIndex === b.beatIndex) ?? b) : b));
  return { ...best, beats, confidence: Math.min(best.confidence, ...beats.map((b) => b.confidence)) };
}

/** Library arm picks self-correct keeps when the beat's words name them outright (namedPick). */
// wave / beckon: since scratch_head (also a cycling arm pose) joined the library, the same-kind re-pick could swap a
// named wave for a head scratch ("wave hello" s1602, 2026-12-23); a wave the words name is kept like a named point
export const NAMED_KEEP: ReadonlySet<string> = new Set(['shrug', 'point_forward', 'point_side', 'point_back', 'wave', 'beckon']);

/**
 * A library shrug or point the beat's words name outright (rules.ts: "shrug", "I don't know", "dunno"; "point behind
 * you" -> point_back, "point to the right" -> point_side) is kept like a card-staged part (script or keep only). The
 * still-frame verifier cannot judge them: it fails the palms-up shrug often enough that self-correct swapped an arm to
 * beckon / arm_out_side or a custom in 1-3 of 6 "I don't know" runs ("I don't know" plans carry no move card; the
 * shoulder lift only plays on the library shrug, docs/shrug.md), and it misreads aimed points (a point_back as "arm
 * hanging down at the side"), re-picking point_back -> point_side (the door behind you pointed sideways) and
 * point_side -> point_forward (a ~40 deg diagonal with the twist; docs/point.md).
 */
export function namedPick(d: SequenceDecision, beat: number, part: BodyPart, poses: PoseOption[]): boolean {
  if (part !== 'left_arm' && part !== 'right_arm') return false;
  const from = d.beats.find((x) => x.beatIndex === beat)?.poses[part];
  if (!from || !NAMED_KEEP.has(from)) return false;
  const words = `${d.plan.beats.find((x) => x.index === beat)?.phrase ?? ''} ${d.plan.script?.beats[beat]?.action ?? ''}`;
  const named = rulesBeatDecision(words, beat, buildOptionSets(poses)).poses;
  // a point may sit on either arm (coherentAim moves a side / back point to the arm on the side the body turns to)
  // (a wave may be played by either hand: the rules default to the right, the model often waves with the left)
  return named[part] === from || ((from.startsWith('point_') || from === 'wave' || from === 'beckon') && (named.left_arm === from || named.right_arm === from));
}

/**
 * A part an in-place leg cycle drives (legcycle.ts, docs/legcycle.md): the legs of a beat on the spot whose words
 * name marching / running / stomping / foot tapping, and the arms the cycle swings (rest, a swing pose or a custom
 * swing). Kept like a card-staged part (script or keep only): a still frame cannot show a cycle, so the verifier failed
 * "swing the arms forward and back" and self-correct re-picked point_forward / reach_forward or solved a custom arm
 * held straight forward (run in place 2026-12-23: 4 of 6 runs had a forward-held arm).
 */
export function legCyclePart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const b = d.beats.find((x) => x.beatIndex === beat);
  if (!b) return false;
  const words = d.plan.script?.beats[beat]?.action ?? d.plan.beats.find((x) => x.index === beat)?.phrase ?? '';
  const c = legCycleOf(words, b.poses, b.root, b.tempo, (p, n) => b.customPoses?.find((cp) => cp.name === n && cp.part === p)?.description ?? getPose(p, n)?.description, d.prompt);
  if (!c) return false;
  return part === 'legs' || (part === 'left_arm' && c.arms.includes('l')) || (part === 'right_arm' && c.arms.includes('r'));
}

/**
 * A part a staged throw drives (throw.ts, docs/throw.md): every part of a release beat, the arms and trunk of the
 * wind-up beat before it. Kept like a card-staged part (script or keep only): the verifier's still frame of a whip
 * failed "swing the right arm forward" and self-correct re-picked or solved poses the throw does not use.
 */
export function throwPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  if (!THROW_STAGING.physical) return false;
  const t = throwBeatsOf(d).get(beat);
  return !!t && throwParts(t).includes(part);
}

/** A part a staged spin drives (spin.ts, docs/spin.md): the legs, arms, trunk and head of the spin beat. */
export function spinPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  if (!SPIN_STAGING.on) return false;
  const s = spinBeatsOf(d).get(beat);
  return !!s && spinParts(s).includes(part);
}

/**
 * A part a floor reach drives (floorreach.ts, docs/floorreach.md): every part of a reach beat (the solve puts the hand
 * on the floor: a re-picked reach_forward / bow still stops at the knees), the carrying arm and the legs of its rise.
 */
export function floorPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  if (!FLOOR_REACH.on) return false;
  const f = floorBeatsOf(d).get(beat);
  return !!f && floorParts(f).includes(part);
}

/**
 * A part a staged push / pull drives (effort.ts, docs/push.md): every part of its beats (the stance, the body line,
 * the hands on the door / rope are solved: a re-picked reach_forward or a solved custom arm is not used).
 */
export function effortPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  if (!EFFORT_STAGING.on) return false;
  return effortBeatsOf(d).has(beat) && effortParts().includes(part);
}

/**
 * A part a staged chair sit drives (chair.ts, docs/sit.md): the legs and trunk of every beat of the run (the seat
 * height, the level thighs, the crossed knee are solved: a re-picked squat / kneel or a solved custom leg is not
 * used), and the head and arms of its sit-down, cross, typing and stand-up beats.
 */
export function chairPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  if (toolRunIn(d)) return false;
  const b = chairRunOf(d)?.beats.find((x) => x.beatIndex === beat);
  return !!b && chairParts(b).includes(part);
}

/**
 * A part a staged fall / get-up drives (fall.ts, docs/fall.md): every part of every beat of the run (the trip, the
 * catch on hands and knees, the lying pose and the get-up are solved whole: a re-picked squat / kneel / arm pose is
 * not used).
 */
export function fallPart(d: SequenceDecision, beat: number, _part: BodyPart): boolean {
  if (chairRunOf(d) || toolRunIn(d)) return false;
  return !!fallRunOf(d)?.beats.some((x) => x.beatIndex === beat);
}

/**
 * A part a staged acrobatic move drives (acro.ts, docs/acro.md): every part of every beat of the run (the inversion
 * on the hands, the roll, the flip and the split are solved whole: a re-picked lunge / crouch / kick or arm pose is
 * not used).
 */
export function acroPart(d: SequenceDecision, beat: number, _part: BodyPart): boolean {
  if (chairRunOf(d) || toolRunIn(d)) return false;
  return !!acroRunOf(d)?.beats.some((x) => x.beatIndex === beat);
}

/**
 * A part a staged carry drives (carry.ts, docs/carry.md): the loaded arm(s), the free arm (unless the words name a
 * free-hand gesture) and the trunk of a beat holding the load (a re-picked reach_forward / lean_back is not the carry).
 */
export function carryPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  if (!CARRY_STAGING.on) return false;
  const c = carryBeatsOf(d).get(beat);
  return !!c && (carryParts(c) as BodyPart[]).includes(part);
}

/**
 * A part a staged hand-look drives (handlook.ts, docs/handlook.md): every part of every beat of its run (the hand up in
 * front of the eyes, the head on it, the foot tap are solved: a re-picked cross_chest / hand_on_hip / custom arm, or
 * a look_down head, is not used).
 */
export function handLookPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  if (chairRunOf(d) || fallRunOf(d) || toolRunIn(d)) return false;
  const r = handLookRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (handLookParts() as BodyPart[]).includes(part);
}

/**
 * A part a staged clap drives (clap.ts, docs/clap.md): every part of every beat of its run (the palms striking at the
 * style's height and rate, the trunk / head / knee bounce are solved: a re-picked lean_forward / look_down / custom
 * arm is not used).
 */
export function clapPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  if (chairRunOf(d) || fallRunOf(d) || handLookRunOf(d) || toolRunIn(d) || planAnchor(d.plan)) return false;
  const r = clapRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (clapParts() as BodyPart[]).includes(part);
}

/**
 * A part a staged boxing run drives (box.ts, docs/box.md): every part of every beat of its run (the stance, the guard,
 * the bounce and the punches are solved: a re-picked point_forward / cross_chest / custom arm is not used).
 */
export function boxPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  if (chairRunOf(d) || fallRunOf(d) || handLookRunOf(d) || clapRunOf(d) || toolRunIn(d) || planAnchor(d.plan)) return false;
  const r = boxRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (boxParts() as BodyPart[]).includes(part);
}

/**
 * A part a staged instrument run drives (instrument.ts, docs/instrument.md): every part of every beat of its run (the
 * hands are solved onto the instrument, the trunk / head / feet play with it: a re-picked cross_chest / reach_forward /
 * custom arm is not used).
 */
export function instrumentPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  if (instrumentBlockedByCard(d.plan)) return false;
  const r = instrumentRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (instrumentParts() as BodyPart[]).includes(part);
}

/** The staged tool run compile.ts plays (tool.ts): none under a staged instrument or a move card. */
function toolRunIn(d: SequenceDecision) {
  if (toolBlockedByCard(d.plan) || (!instrumentBlockedByCard(d.plan) && instrumentRunOf(d))) return undefined;
  return toolRunOf(d);
}

/**
 * A part a staged tool run drives (tool.ts, docs/tool.md): every part of every beat of its run (both hands are solved
 * onto the broom / mop / rake / shovel / roller or the oars, the trunk / legs / feet / head work with it: a re-picked
 * lean_forward / reach_forward / squat or a custom arm is not used).
 */
export function toolPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = toolRunIn(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (toolParts() as BodyPart[]).includes(part);
}

/**
 * A part a staged swim drives (swim.ts, docs/swim.md): every part of every beat (the whole clip is in the water: the
 * body line, the roll, the arm cycle, the kick and the breaths are solved; a re-picked lean_forward / raise_overhead /
 * march or a custom part is not used).
 */
export function swimPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = swimRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (swimParts() as BodyPart[]).includes(part);
}

/**
 * A part a staged hop / skip / hopscotch / one-leg balance drives (hop.ts, docs/hop.md): every part of every beat (the
 * foot contacts, the flights, the free leg, the arms and the trunk are solved: a re-picked jump_tuck / kick / march or a
 * custom part is not used).
 */
export function hopPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = hopRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (hopParts() as BodyPart[]).includes(part);
}

/** A staged grooming run's beats (groom.ts): the hands on the head / face and the body around them are solved per frame, nothing to re-pick. */
export function groomPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = groomRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (groomParts() as BodyPart[]).includes(part);
}

/** A staged march / attention's beats (march.ts, docs/marchpray.md): the paces, the arm swing, the salute and the posture are solved per frame, nothing to re-pick. */
export function marchPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = marchRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (marchParts() as BodyPart[]).includes(part);
}

/** A staged prayer's beats (pray.ts, docs/marchpray.md): the palms at the sternum, the bowed head and the kneel are solved per frame, nothing to re-pick. */
export function prayPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = prayRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (prayParts() as BodyPart[]).includes(part);
}

/** A staged door interaction's beats (door.ts, docs/door.md): the steps, the hand on the handle / the key / the knock and the gaze are solved per frame, nothing to re-pick. */
export function doorPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = doorRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (doorParts() as BodyPart[]).includes(part);
}
/** A staged greeting's beats (greet.ts, docs/greet.md): the steps, the hands on the implied partner and the gaze on their face are solved per frame, nothing to re-pick. */
export function greetPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = greetRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (greetParts() as BodyPart[]).includes(part);
}

/** A staged floor exercise / lift's beats (gym.ts, docs/gym.md): the body on the floor, the reps and the props in the hands are solved per frame, nothing to re-pick. */
export function gymPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = gymRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (gymParts() as BodyPart[]).includes(part);
}

/** A staged phone call / selfie's beats (phone.ts, docs/phone.md): the standing / turning body, the phone hand at the pocket, the screen, the ear or up for the selfie, the free hand's taps, gestures and peace sign, and the head are solved per frame, nothing to re-pick. */
export function phonePart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = phoneRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (phoneParts() as BodyPart[]).includes(part);
}
/** A staged chore's beats (chores.ts, docs/chores.md): the standing / stepping body, the hands on the plate and the sponge, the iron, the shirt, the can and the gaze are solved per frame, nothing to re-pick. */
/** A staged board-sport run's beats (board.ts, docs/board.md): the rider, the pushes, the stance, the turns and the poles are solved per frame on the board's path, nothing to re-pick. */
export function boardPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  // (a ride, ride.ts, and a mount, mount.ts, the same way: every part of its beats)
  const r = boardRunOf(d) ?? rideRunOf(d) ?? mountRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (boardParts() as BodyPart[]).includes(part);
}
/** A staged juggle / yoga pose / jacket's beats (jugyoga.ts, docs/jugyoga.md): the body, both hands and the head are solved per frame, nothing to re-pick. */
export function jyPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = jyRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (jyParts() as BodyPart[]).includes(part);
}
/** A staged moonwalk / tai chi form / stretch's beats (flow.ts, docs/flow.md): the body, both hands and the head are solved per frame, nothing to re-pick. */
export function flowPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = flowRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (flowParts() as BodyPart[]).includes(part);
}
/** A staged macarena / shoe tying / binocular look's beats (mlb.ts, docs/mlb.md): the body, both hands and the head are solved per frame, nothing to re-pick. */
export function mlbPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = mlbRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (mlbParts() as BodyPart[]).includes(part);
}
/** A staged fencing bout / bowling approach / rope climb's beats (fencebowl.ts, docs/fencebowl.md): the body, both hands and the head are solved per frame, nothing to re-pick. */
export function fwPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = fwRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (fwParts() as BodyPart[]).includes(part);
}

/** A crawl / climbing-wall / windmill beat (floorwall.ts) is staged whole: its parts are not refined per beat. */
export function flwPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  if (fwRunOf(d)) return false;
  const r = flwRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (flwParts() as BodyPart[]).includes(part);
}
/** A staged reaction's beats (react.ts, docs/react.md): the startle / tantrum / laugh body, both hands and the head are solved per frame, nothing to re-pick. */
export function reactPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = reactRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (reactParts() as BodyPart[]).includes(part);
}

/** A staged one-handed tool run's beats (handtool.ts, docs/handtool.md): the standing / stepping body, the hand on the vacuum / the hammer, the free hand and the gaze are solved per frame, nothing to re-pick. */
/** A staged fishing / archery run's beats (fishbow.ts, docs/fishbow.md): the standing body, the hands on the rod / reel or the bow / string, the gaze are solved per frame, nothing to re-pick. */
export function fishBowPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = fishBowRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (fishBowParts() as BodyPart[]).includes(part);
}
export function handToolPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = handToolRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (handToolParts() as BodyPart[]).includes(part);
}
export function chorePart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = choreRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (choreParts() as BodyPart[]).includes(part);
}
/** A staged table task's beats (table.ts, docs/table.md): the seated / standing body, the hands on the keys / fork / ladle / cup and the gaze are solved per frame, nothing to re-pick. */
export function tablePart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = tableRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (tableParts() as BodyPart[]).includes(part);
}

/** A staged swing / throw's beats (swing.ts, docs/swing.md): the stance, the sweep, the hands on the bat / racket / club / disc and the gaze are solved per frame, nothing to re-pick. */
export function swingPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = swingRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (swingParts() as BodyPart[]).includes(part);
}

/** A staged ball run's beats (ball.ts, docs/ball.md): the hands on the ball, the stance, the kick's legs and the gaze are solved per frame, nothing to re-pick. */
export function ballPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  const r = ballRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (ballParts() as BodyPart[]).includes(part);
}

/**
 * A part a staged stair / ladder climb drives (stairs.ts, docs/stairs.md): every part of every beat of its run (the
 * feet on the treads, the rise per step, the swing knee, the lean and the gaze are solved: a re-picked march / crouch /
 * raise_overhead or a custom leg is not used).
 */
export function stairPart(d: SequenceDecision, beat: number, part: BodyPart): boolean {
  if (chairRunOf(d) || fallRunOf(d) || instrumentRunOf(d) || toolRunIn(d) || planAnchor(d.plan)) return false;
  const r = stairRunOf(d);
  return !!r && r.beats.some((b) => b.beatIndex === beat) && (stairParts() as BodyPart[]).includes(part);
}

export interface LevelAvailability { repick: boolean; custom: boolean; reference: boolean; cycle: boolean; script: boolean }
export interface AttemptLog { levels: SCLevel[]; tried: string[] }
/** Which levels may still be tried for a mismatch (failed levels / picks are excluded). Pure. */
export function availableLevels(m: Pick<SCMismatch, 'part' | 'kind'>, beat: Pick<BeatDecision, 'alternate'>, log: AttemptLog | undefined, opts: { allowReference: boolean; allowScript: boolean; allowCycle: boolean; libraryLeft: number; rhythmic?: number; cardStaged?: boolean; bound?: EngineBinding; cycleOk?: boolean }): SCLevel[] {
  const used = (l: SCLevel) => (log?.levels ?? []).filter((x) => x === l).length;
  const out: SCLevel[] = [];
  // a part the move card staged (docs/anchor.md) is the real move's geometry: the script's notes (often vaguer, or the
  // thing that is wrong) do not replace it part by part; only a script rewrite (which re-stages the card) or keep.
  // The circling arm of a card cycle is driven by the cycle, so no part pose would change it either.
  if (m.part && (opts.cardStaged || beat.alternate?.circle?.arm === m.part)) {
    if (opts.allowScript && used('script') < 1) out.push('script');
    out.push('keep');
    return out;
  }
  if (m.part) {
    if (opts.libraryLeft > 0 && used('repick') < 2) out.push('repick');
    // an engine-bound pick (engine-bound.ts: oscillation, jump, sit, contact, gait) is only re-picked from the library:
    // a custom / reference pose is joint angles only and would drop what the engine does with the library pose
    if (!opts.bound && used('custom') < 1) out.push('custom');
    if (!opts.bound && opts.allowReference && used('reference') < 1) out.push('reference');
  } else if (m.kind === 'intent' || m.kind === 'feedback' || m.kind === 'move') {
    // the whole beat does not read: a reference picture re-poses every directed part at once
    if (opts.allowReference && used('reference') < 1) out.push('reference');
  }
  // a pose-pair cycle; rebuilt once more when its own "does it read" check fails
  // only for rhythmic actions (the verifier's rhythmic predicate), never for a held pose
  // (a move card's own cycle is the real move's rhythm: never rebuilt from the script)
  if (opts.allowCycle && opts.cycleOk !== false && (opts.rhythmic ?? 1) >= 0.5 && (!beat.alternate || (m.kind === 'cycle' && !beat.alternate.fromCard)) && used('cycle') < 2) out.push('cycle');
  if (opts.allowScript && used('script') < 1) out.push('script');
  out.push('keep');
  return out;
}

// ---------------- pure: key moments ----------------
const POSE_ROLES_SKIP = new Set(['gait', 'clear', 'return', 'cycle', 'land', 'recover', 'settle', 'blend', 'air']);
/**
 * Key moment of each beat: the arrival of its key pose (jumps: the apex), then a little into the hold so the overlap
 * lag has landed; beats with a pose-pair cycle add the first B phase. Pure.
 */
export function keyMoments(clip: HumanoidClip, beats: Pick<BeatDecision, 'beatIndex' | 'alternate'>[]): Map<number, number[]> {
  const keys = clip.keys as CompiledPoseKey[];
  const out = new Map<number, number[]>();
  for (const b of beats) {
    const k = keys.filter((x) => x.beatIndex === b.beatIndex);
    if (!k.length) { out.set(b.beatIndex, [Math.round(clip.durationMs / 2)]); continue; }
    // dance mode (docs/dance.md): the beat's counts; the second count has the phase's pose landed, the third shows
    // the other side of a cycle
    const counts = k.filter((x) => x.role === 'dance' && x.kind === 'pose');
    if (counts.length) {
      const at = (i: number) => counts[Math.min(counts.length - 1, i)].tMs;
      out.set(b.beatIndex, b.alternate ? [at(1), at(2)] : [at(1)]);
      continue;
    }
    const apex = k.find((x) => x.role === 'apex');
    const poses = k.filter((x) => x.kind === 'pose' && !POSE_ROLES_SKIP.has(x.role ?? '') && x.role !== 'apex');
    const arrival = apex ?? poses[poses.length - 1] ?? k[0];
    const ai = keys.indexOf(arrival);
    // end of the hold = the last key of this beat before a return move / the next beat
    let end = arrival.tMs;
    for (let i = ai + 1; i < keys.length && keys[i].beatIndex === b.beatIndex && keys[i].role !== 'return'; i++) end = keys[i].tMs;
    const cycleKeys = k.filter((x) => x.role === 'cycle');
    const holdEnd = b.alternate && cycleKeys.length ? arrival.tMs : end;
    const t = apex ? apex.tMs : Math.round(arrival.tMs + Math.min(300, Math.max(0, (holdEnd - arrival.tMs) / 2)));
    const times = [Math.min(clip.durationMs, t)];
    if (b.alternate && cycleKeys.length >= alternateKeysToB(b.alternate)) times.push(cycleKeys[alternateKeysToB(b.alternate) - 1].tMs);
    else if (b.alternate) times.push(Math.min(clip.durationMs, arrival.tMs + (alternateBTimes(b.alternate)[0] ?? 0)));
    out.set(b.beatIndex, times);
  }
  return out;
}

// ---------------- helpers ----------------
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const quote = (s: string) => `"${s.replace(/"/g, "'")}"`;
const PART_WORD: Record<BodyPart, string> = { head: 'head', spine: 'torso', left_arm: 'left arm', right_arm: 'right arm', legs: 'legs' };
const sideNote = (part: BodyPart) => (part === 'left_arm' ? " (the character's own LEFT arm: in the front view it appears on the RIGHT side of the image)" : part === 'right_arm' ? " (the character's own RIGHT arm: in the front view it appears on the LEFT side of the image)" : '');

/** Parts the beat actively directs (direction not "hold" and not masked off). */
export function activeParts(bs: BeatScript | undefined, d: BeatDecision): { part: BodyPart; direction: string }[] {
  if (!bs) return [];
  return BODY_PARTS.filter((p) => !isHoldDirection(bs.body[p]) && d.active?.[p] !== false).map((p) => ({ part: p, direction: bs.body[p] }));
}

function effectivePoses(d: SequenceDecision): Map<number, Record<BodyPart, string>> {
  for (const b of d.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp);
  const sorted = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  const eff = resolvePoses(sorted);
  return new Map(sorted.map((b, i) => [b.beatIndex, eff[i]]));
}

/** Verify identity of one beat: what is rendered there and what it is checked against. */
export function beatFingerprint(d: SequenceDecision, beat: number, eff: Record<BodyPart, string> | undefined, feedback?: string): string {
  const b = d.beats.find((x) => x.beatIndex === beat);
  const bs = d.plan.script?.beats[beat];
  return stableJson({ d: b ? decisionFingerprint(b) : null, g: b?.segment ? `${b.segment.id}|${b.segment.parts}|${b.segment.mirror}|${b.segment.speed}|${b.segment.amplitude}` : undefined, c: b?.customPoses?.map((p) => p.name), a: b?.alternate, e: eff, s: bs ? { body: bs.body, action: bs.action } : null, f: feedback ?? '', last: beat === Math.max(...d.beats.map((x) => x.beatIndex)), p: d.personality?.knobs, l: d.lively?.seed });
}

/** A real-motion beat verifying below this (or failing its intent check) is tried from poses (segmentFallback). */
export const SEGMENT_FALLBACK_BELOW = 0.55;
/** Real-motion beats whose verify says the action does not read: intent fails, or the beat scores low. Pure. */
export function weakSegmentBeats(d: SequenceDecision, beats: SCBeatVerify[]): number[] {
  return d.beats.filter((b) => b.segment).map((b) => b.beatIndex).filter((i) => {
    const v = beats.find((x) => x.beat === i);
    return !!v && (v.score < SEGMENT_FALLBACK_BELOW || v.checks.some((c) => c.kind === 'intent' && !c.pass));
  });
}

// ---------------- the loop ----------------
export type RenderView = 'front34' | 'side' | 'front';
export interface SelfCorrectDeps {
  callFn?: typeof callDecisions;
  call?: CallOptions;
  /** Render frames of a clip (our renderer). */
  frames: (clip: HumanoidClip, times: number[], view: RenderView) => Promise<Buffer[]>;
  /** Contact sheet (global checks, script level). */
  sheet?: (clip: HumanoidClip) => Promise<Buffer | undefined>;
  poses: PoseOption[];
  /** Script level. */
  reviser?: ScriptReviser;
  restage?: (plan: BeatPlan) => Promise<SequenceDecision>;
  /**
   * Reference level for a beat that stages a move-card key pose (docs/anchor.md): the card's own reference image of
   * that key pose (cached by card + key). Falls back to `reference` with the card's description.
   */
  cardReference?: (card: MoveCard, keyId: string, base: Buffer) => Promise<{ joints: Record<JointName, Euler>; costUsd: number; url?: string; cached?: boolean } | undefined>;
  /** Reference level: redraw our mannequin render in a described pose (image model), and read a pose back. */
  reference?: (description: string, base: Buffer) => Promise<{ png: Buffer; joints: Record<JointName, Euler>; costUsd: number; url?: string; cached?: boolean }>;
  /** Persist a frame for the dashboard; returns its URL. */
  saveFrame?: (name: string, png: Buffer) => string | undefined;
  compile?: (d: SequenceDecision) => HumanoidClip;
  log?: (msg: string) => void;
}
export interface SelfCorrectOptions {
  /** Max correction rounds (default 3). */
  rounds?: number;
  /**
   * Real-motion fallback (docs/defaults.md): a beat playing a recorded segment whose verify fails its intent check
   * (or scores below SEGMENT_FALLBACK_BELOW) is re-verified staged from poses, and the poses version is kept when that
   * beat verifies better. Runs once, before the rounds; no realism guard (it trades realism for a readable action).
   * Default true.
   */
  segmentFallback?: boolean;
  /** The user's feedback on this version (adds feedback checks). */
  feedback?: string;
  history?: string[];
  allowReference?: boolean;
  allowScript?: boolean;
  allowCycle?: boolean;
  /** Contact-sheet checks (prompt / feedback). Default: on when there is feedback. */
  global?: boolean;
  /** Side view frame in the verify call (default true). */
  sideView?: boolean;
  /**
   * Realism guard: reject a correction whose beat (part rounds) or clip (script rounds) loses more than this much
   * realism (tree model, 0..1). false = off. Default REALISM_GUARD.
   */
  realismGuard?: number | false;
  /**
   * Verify against the move card when the plan carries one (plan.anchor, docs/anchor.md): per anchored beat a "does
   * the frame show key pose X of <move>?" check, and a contact-sheet "does it look like the real <move>?" check.
   * Default true.
   */
  card?: boolean;
  /**
   * Engine-bound guard (engine-bound.ts, docs/custompose.md): a part whose library pick oscillates, jumps, sits,
   * touches, or walks (travelling beat) is never replaced by a custom / reference pose, and a beat that travels or
   * already plays an oscillating / contact pose gets no text-solved pose-pair cycle. Default true; false = the old
   * behaviour (any part may be replaced).
   */
  protectEngine?: boolean;
  /**
   * Fast loop (docs/gen-bench.md "Self-correct fast"): the same rounds, levels and guards with less waiting. The frames
   * are captured while the target angles are asked; the corrections of different beats run in parallel (each beat's
   * own corrections stay in order); the Tier 1 / realism guard checks the merged candidate once (one compile, one
   * check) and falls back to the per-beat checks only when the merge fails it; the best version's hard fails and
   * realism are computed once per version; without feedback, a round whose corrections were kept is the last one.
   * Default SC_FAST (on; HUMANOID_SC_FAST=0 = the old serial loop that always runs every round).
   */
  fast?: boolean;
  /** End the loop after a round whose corrections were kept (default: fast and no feedback). */
  stopAfterKept?: boolean;
}
export const REALISM_GUARD = 0.3;
/** HUMANOID_SC_FAST=0 restores the serial self-correct loop (SelfCorrectOptions.fast). */
export const SC_FAST = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_SC_FAST !== '0';
export interface SelfCorrectResult { decision: SequenceDecision; clip: HumanoidClip; report: SelfCorrectReport }

interface VerifyState { beats: SCBeatVerify[]; global: SCCheck[]; score: number; costUsd: number; ms: { capture: number; verify: number } }

const LEVEL_DESCRIPTIONS: Record<SCLevel, string> = {
  repick: 'Another pose from the pose library stages this direction better (re-pick, excluding the poses that already failed).',
  custom: 'No library pose fits: set this body part\'s joint angles directly from the direction (custom pose).',
  reference: 'A named signature pose or dance move that is hard to describe in angles: draw a reference picture of it and copy the pose.',
  cycle: 'The direction is a rhythmic repetition between two positions (a dance step, flapping, jumping jacks): stage it as a repeating pose pair.',
  script: 'The direction itself is wrong, missing or contradictory for what the prompt / feedback wants, or beats must be added, removed or reordered: rewrite the script.',
  keep: 'The frames actually match well enough (the check was too strict): leave it as it is.',
  poses: 'Play this real-motion beat from poses instead (only used by the segment fallback, never offered).',
};

export class SelfCorrector {
  private readonly targets = new Map<string, PartTarget>();
  private cost = 0;
  /** Fast loop: hard fails / per-beat realism of a clip already checked (the best version is checked once). */
  private readonly hardCache = new WeakMap<HumanoidClip, string[]>();
  /** The run's fast flag (SelfCorrectOptions.fast), for hardFails. */
  private fast = SC_FAST;
  private readonly realCache = new WeakMap<HumanoidClip, Map<number, number>>();
  constructor(readonly deps: SelfCorrectDeps) {}

  /** Tier 1 hard checks that fail on a clip (a correction must never add one). */
  hardFails(clip: HumanoidClip, d: SequenceDecision, cache = false): string[] {
    if (cache) {
      const hit = this.hardCache.get(clip);
      if (hit) return hit;
      const r = this.hardFails(clip, d);
      this.hardCache.set(clip, r);
      return r;
    }
    try {
      // (fast: only the hard checks are computed; the soft ones, timing's idle-free resample above all, cost seconds on long clips)
      return runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d, this.fast ? { only: HUMANOID_HARD_CHECKS } : {}).filter((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name)).map((c) => c.name);
    } catch { return []; }
  }

  private compile(d: SequenceDecision): HumanoidClip {
    for (const b of d.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp);
    return (this.deps.compile ?? compileClip)(d);
  }

  private async ask(developer: string, user: string, questions: DecisionQuestion[], images?: Buffer[]): Promise<Record<string, DecisionAnswer>> {
    if (!questions.length) return {};
    const call = this.deps.callFn ?? callDecisions;
    const req: DecisionsRequest = { input: [{ role: 'developer', content: developer }, { role: 'user', content: user }], questions, ...(images?.length ? { images: images.map((data) => ({ data })) } : {}) };
    const r = await call(req, { timeoutMs: 45_000, ...this.deps.call });
    this.cost += r.costUsd;
    return r.byName;
  }

  // ---------- targets (text direction -> angle bins) ----------
  private targetKey = (action: string, part: BodyPart, direction: string, prefix = '') => `${prefix}|${part}|${action}|${direction}`;
  async ensureTargets(d: SequenceDecision): Promise<void> {
    const script = d.plan.script;
    if (!script) return;
    await Promise.all(d.beats.map(async (b) => {
      const bs = script.beats[b.beatIndex];
      const parts = activeParts(bs, b).filter((p) => !this.targets.has(this.targetKey(bs.action, p.part, p.direction)));
      if (!parts.length) return;
      try {
        const by = await this.ask(
          'You are an animation director translating written body-part directions into joint angles. Answer each question about the pose the direction describes for the named body part. Left and right are the character\'s own.',
          `Prompt: ${quote(d.plan.prompt)}\nBeat ${b.beatIndex + 1}: ${quote(bs.action)} (${bs.intent})`,
          textParamQuestions(parts, { action: bs.action }),
        );
        const dist = distOf(by);
        for (const p of parts) this.targets.set(this.targetKey(bs.action, p.part, p.direction), partTargetFromAnswers(p.part, dist));
      } catch (e) {
        this.deps.log?.(`selfcorrect: target angles failed for beat ${b.beatIndex + 1}: ${(e as Error).message}`);
      }
    }));
  }
  targetFor(bs: BeatScript, part: BodyPart): PartTarget | undefined {
    return this.targets.get(this.targetKey(bs.action, part, bs.body[part]));
  }

  // ---------- verify ----------
  async verify(d: SequenceDecision, clip: HumanoidClip, opts: SelfCorrectOptions, prev?: VerifyState, round = 0): Promise<VerifyState> {
    const c0 = this.cost;
    const eff = effectivePoses(d);
    const fb = opts.feedback?.trim();
    const fps = new Map(d.beats.map((b) => [b.beatIndex, beatFingerprint(d, b.beatIndex, eff.get(b.beatIndex), fb)]));
    const reuse = new Map<number, SCBeatVerify>();
    for (const pb of prev?.beats ?? []) if (fps.get(pb.beat) === pb.fingerprint) reuse.set(pb.beat, { ...pb, reused: true });
    const todo = d.beats.filter((b) => !reuse.has(b.beatIndex));
    const fast = opts.fast ?? SC_FAST;
    // (fast: the frames are captured while the target angles are asked; they do not depend on them)
    const targetsP = this.ensureTargets(d);
    if (!fast) await targetsP;
    const moments = keyMoments(clip, d.beats);
    // frames: front 3/4 at every key time (+ B phases), side view at the key pose
    const t0 = performance.now();
    const frontTimes = todo.flatMap((b) => moments.get(b.beatIndex)!);
    const sideTimes = opts.sideView === false ? [] : todo.map((b) => moments.get(b.beatIndex)![0]);
    let front: Buffer[] = [], side: Buffer[] = [];
    if (todo.length) {
      front = await this.deps.frames(clip, frontTimes, 'front34');
      if (sideTimes.length) side = await this.deps.frames(clip, sideTimes, 'side');
    }
    if (fast) await targetsP;
    const anchor = opts.card === false ? undefined : planAnchor(d.plan);
    const wantGlobal = opts.global ?? (!!fb || !!anchor);
    const sheetP = wantGlobal && this.deps.sheet ? this.deps.sheet(clip) : Promise.resolve(undefined);
    const capture = performance.now() - t0;
    const t1 = performance.now();
    let fi = 0;
    const jobs = todo.map((b, k) => {
      const times = moments.get(b.beatIndex)!;
      const imgs = front.slice(fi, fi + times.length);
      fi += times.length;
      return this.verifyBeat(d, clip, b, times, imgs, side[k], opts, eff, fps.get(b.beatIndex)!, round);
    });
    const fresh = await Promise.all(jobs);
    const beats = d.beats.map((b) => reuse.get(b.beatIndex) ?? fresh.find((x) => x.beat === b.beatIndex)!).sort((a, b) => a.beat - b.beat);
    let global: SCCheck[] = [];
    const sheet = await sheetP;
    if (wantGlobal && sheet) global = await this.verifyGlobal(d, sheet, fb, anchor);
    const verify = performance.now() - t1;
    return { beats, global, score: clipScore(beats, global), costUsd: this.cost - c0, ms: { capture, verify } };
  }

  private async verifyBeat(d: SequenceDecision, clip: HumanoidClip, b: BeatDecision, times: number[], front: Buffer[], side: Buffer | undefined, opts: SelfCorrectOptions, eff: Map<number, Record<BodyPart, string>>, fingerprint: string, round: number): Promise<SCBeatVerify> {
    const i = b.beatIndex;
    const bs = d.plan.script?.beats[i];
    const phrase = bs?.action ?? d.plan.beats.find((x) => x.index === i)?.phrase ?? '';
    const last = i === Math.max(...d.beats.map((x) => x.beatIndex));
    const fb = opts.feedback?.trim();
    const parts = activeParts(bs, b);
    const qs: DecisionQuestion[] = [];
    const labels: Record<string, { kind: SCCheckKind; part?: BodyPart; label: string }> = {};
    const add = (name: string, kind: SCCheckKind, label: string, instructions: string, part?: BodyPart) => {
      qs.push({ type: 'predicate', name, instructions });
      labels[name] = { kind, label, ...(part ? { part } : {}) };
    };
    // measured pose at the key moment (exact joints)
    const joints = sampleClip(clip, times[0]).joints as JointPose;
    const mp = measureParams(joints);
    const measured: Partial<Record<BodyPart, string>> = {};
    for (const part of BODY_PARTS) measured[part] = partPhrase(part, mp);
    for (const { part, direction } of parts) {
      add(`part_${part}`, 'part', `${PART_WORD[part]} matches ${quote(direction)}`,
        `Look at the character's ${PART_WORD[part]}${sideNote(part)}. The director's note for it in this beat: ${quote(direction)}. Does the ${PART_WORD[part]} in the frames match this note (position and shape; ignore small differences)?`, part);
      const tgt = bs ? this.targetFor(bs, part) : undefined;
      if (tgt && tgt.meanConfidence >= 0.5 && (part === 'left_arm' || part === 'right_arm' || part === 'legs')) {
        const ph = partPhrase(part, tgt.params);
        add(`feat_${part}`, 'feature', `${ph}?`, `Is the character's ${ph}${sideNote(part)}?`, part);
      }
    }
    add('intent', 'intent', `reads as ${quote(phrase)}`, `Does the frame clearly and recognisably show the character doing ${quote(phrase)}, as its part of ${quote(d.plan.prompt)}? (For a named dance or signature move, it must look like the real, well-known move.)`);
    qs.push({ type: 'predicate', name: 'rhythmic', instructions: `Is the beat's action ${quote(phrase)} a rhythmic REPEATED movement (a dance step, flapping, jumping jacks, marching, bouncing, galloping) rather than reaching and holding one pose?` });
    add('natural', 'natural', 'pose looks natural and stable', 'Does the pose look natural and physically stable: balanced over the feet, no joint bent the wrong way, no hand or forearm buried inside the body, nothing awkwardly twisted?');
    if (last) add('ending', 'ending', 'the ending looks natural and settled', `This is the FINAL pose of the whole performance of ${quote(d.plan.prompt)}. Does it look like an intentional, natural ending: either a settled pose, or the performance's signature pose held deliberately and in balance? Answer no only if it looks frozen mid-transition, awkwardly twisted, off balance or strange.`);
    if (fb) add('feedback', 'feedback', `satisfies ${quote(fb)}`, `The user's feedback on this animation: ${quote(fb)}. If the feedback is about this moment of the performance, do the frames now satisfy it (the problem is gone / what was asked for is visible)? If the feedback is clearly about a different part of the performance, answer yes.`);
    if (b.alternate) add('cycle', 'cycle', 'visibly alternates between two positions', 'Comparing image 1 (one phase) and the last image (the other phase): does the character visibly alternate between two clearly different positions, as in a rhythmic dance step?');
    // move card (docs/anchor.md): the frames against what the REAL move looks like, not against the script
    const anchor = opts.card === false ? undefined : planAnchor(d.plan);
    const ba = anchor?.beats[i];
    const kA = anchor ? keyPose(anchor.card, ba?.key) : undefined;
    const kB = anchor && b.alternate ? keyPose(anchor.card, ba?.cycle) : undefined;
    if (anchor && kA) add('move_key', 'move', `${anchor.card.name}: "${kA.name}"`, `This beat should show the key pose "${kA.name}" of ${anchor.card.name}, as the real move looks: ${kA.summary} (head: ${kA.body.head}; torso: ${kA.body.spine}; left arm: ${kA.body.left_arm}; right arm: ${kA.body.right_arm}; legs: ${kA.body.legs}). Does image 1 show the character in that pose (the shape someone who knows the move would recognise; ignore small differences)?`);
    if (anchor && kB && front.length > 1) add('move_key_b', 'move', `${anchor.card.name}: "${kB.name}" (cycle phase)`, `The other phase of this beat's repeated move should show "${kB.name}" of ${anchor.card.name}: ${kB.summary} Does the last image show the character in that pose?`);
    const images = [front[0], ...(side ? [side] : []), ...front.slice(1)].filter(Boolean);
    const imgNote = [
      'Image 1: the character at the key moment of this beat, three-quarter front view (its own LEFT side appears on the RIGHT of the image).',
      ...(side ? ['Image 2: the same moment seen from the character\'s right side (side view; the character faces the right edge of the image).'] : []),
      ...(front.length > 1 ? [`Image ${side ? 3 : 2}: the same beat at the other phase of its repeated move, three-quarter front view.`] : []),
    ].join(' ');
    const user = [
      `Prompt: ${quote(d.plan.prompt)}`,
      ...(anchor ? [`The prompt names ${anchor.card.name}: ${anchor.card.summary}`] : []),
      `Beat ${i + 1} of ${d.beats.length}: ${quote(phrase)}${bs ? ` (${bs.intent})` : ''}`,
      ...(bs ? ['Director\'s notes for this beat:', ...BODY_PARTS.map((p) => `- ${PART_WORD[p]}: ${isHoldDirection(bs.body[p]) ? 'hold (not involved)' : quote(bs.body[p])}`)] : []),
      imgNote,
    ].join('\n');
    let by: Record<string, DecisionAnswer> = {};
    try {
      by = await this.ask('You check a rendered keyframe of a humanoid character animation (a plain wooden mannequin) against the director\'s notes. Judge only what is visible in the images. Left and right are the character\'s own.', user, qs, images);
    } catch (e) {
      this.deps.log?.(`selfcorrect: verify beat ${i + 1} failed: ${(e as Error).message}`);
    }
    const checks: SCCheck[] = [];
    const rh = by.rhythmic;
    const rhythmic = rh?.type === 'predicate' && Number.isFinite(rh.probability) ? rh.probability : undefined;
    for (const q of qs) {
      if (q.name === 'rhythmic') continue;
      const a = by[q.name];
      if (a?.type !== 'predicate' || !Number.isFinite(a.probability)) continue;
      const L = labels[q.name];
      checks.push({ id: q.name, kind: L.kind, ...(L.part ? { part: L.part } : {}), label: L.label, p: a.probability, pass: a.probability >= PASS, weight: CHECK_WEIGHT[L.kind] });
    }
    // angle checks: exact joints vs the direction's target angles
    if (bs) for (const { part } of parts) {
      const tgt = this.targetFor(bs, part);
      if (!tgt) continue;
      const err = partAngleError(tgt, mp);
      if (!Number.isFinite(err.errorDeg) || err.confidence < MIN_ANGLE_CONFIDENCE) continue;
      const worst = err.items.filter((x) => x.confidence >= MIN_ANGLE_CONFIDENCE).sort((a, b) => b.errorDeg - a.errorDeg)[0];
      checks.push({
        id: `angle_${part}`, kind: 'angle', part, label: `${PART_WORD[part]} angles vs the direction`, p: err.score, pass: err.score >= PASS,
        weight: CHECK_WEIGHT.angle * err.confidence,
        detail: `${Math.round(err.errorDeg)} deg off (worst ${worst?.name.replace(/_/g, ' ')} ${Math.round(worst?.errorDeg ?? 0)} deg); target ${partPhrase(part, tgt.params)}, rendered ${measured[part]}`,
      });
    }
    const frames = this.deps.saveFrame ? front.map((png, k) => this.deps.saveFrame!(`${clip.id}_r${round}_b${i}_${k}`, png)).filter((u): u is string => !!u) : undefined;
    return { beat: i, times, ...(frames?.length ? { frames } : {}), checks, score: weightedScore(checks), fingerprint, measured, ...(rhythmic !== undefined ? { rhythmic } : {}) };
  }

  private async verifyGlobal(d: SequenceDecision, sheet: Buffer, fb?: string, anchor?: PlanAnchor): Promise<SCCheck[]> {
    const qs: DecisionQuestion[] = [{ type: 'predicate', name: 'g_prompt', instructions: `Across the frames, does the character clearly perform ${quote(d.plan.prompt)}, recognisably?` }];
    if (fb) qs.push({ type: 'predicate', name: 'g_feedback', instructions: `A director watched an earlier version and said: ${quote(fb)}. Does THIS animation address that feedback?` });
    if (anchor) qs.push({ type: 'predicate', name: 'g_move', instructions: `${anchor.card.name} really looks like this: ${anchor.card.summary} What makes it recognisable: ${anchor.card.defining.join('; ')}. Given this description, does the animation show the real ${anchor.card.name}, recognisably (not a generic dance or gesture)?` });
    try {
      const by = await this.ask('You review a 3x3 contact sheet of one character animation (a wooden mannequin; time runs left to right, top to bottom).', `Prompt: ${quote(d.plan.prompt)}`, qs, [sheet]);
      return qs.flatMap((q) => {
        const a = by[q.name];
        if (a?.type !== 'predicate') return [];
        const kind: SCCheckKind = q.name === 'g_prompt' ? 'prompt' : q.name === 'g_move' ? 'move' : 'feedback';
        const label = q.name === 'g_prompt' ? `performs ${quote(d.plan.prompt)}` : q.name === 'g_move' ? `looks like the real ${anchor!.card.name}` : `addresses ${quote(fb!)}`;
        // the move check scores low in absolute terms: its pass mark is the judge's calibrated one (judge/reference.ts)
        return [{ id: q.name, kind, label, p: a.probability, pass: a.probability >= (kind === 'move' ? MOVE_REFERENCE_PASS : PASS), weight: CHECK_WEIGHT[kind] }];
      });
    } catch (e) {
      this.deps.log?.(`selfcorrect: global verify failed: ${(e as Error).message}`);
      return [];
    }
  }

  // ---------- correct ----------
  private libraryLeft(part: BodyPart, current: string, log?: AttemptLog): string[] {
    const sets = buildOptionSets(this.deps.poses);
    return sets[part].map((o) => o.value).filter((v) => v !== current && !(log?.tried ?? []).includes(v));
  }

  /** Engine-bound guard inputs for availableLevels (empty when the guard is off). */
  private engineGuard(d: SequenceDecision, b: BeatDecision, part: BodyPart | undefined, opts: SelfCorrectOptions): { bound?: EngineBinding; cycleOk?: boolean } {
    if (opts.protectEngine === false) return {};
    const bound = part ? engineBinding(b, part) : undefined;
    // a move card's beat keeps its card cycle (the real move's rhythm); otherwise the limbs decide (a head nod in a
    // dance beat does not stage the dance's repetition)
    const carded = !!planAnchor(d.plan)?.beats[b.beatIndex]?.key;
    return { ...(bound ? { bound } : {}), cycleOk: carded || cycleAllowed(b, ['left_arm', 'right_arm', 'legs']) };
  }

  async chooseLevels(d: SequenceDecision, mism: SCMismatch[], logs: Map<string, AttemptLog>, opts: Required<Pick<SelfCorrectOptions, 'allowReference' | 'allowScript' | 'allowCycle'>> & SelfCorrectOptions, verify: VerifyState): Promise<{ m: SCMismatch; level: SCLevel; p?: number; options: SCLevel[] }[]> {
    const qs: DecisionQuestion[] = [];
    const avail: SCLevel[][] = [];
    mism.forEach((m, k) => {
      const b = d.beats.find((x) => x.beatIndex === m.beat)!;
      const log = logs.get(logKey(m));
      const current = m.part ? b.poses[m.part] : '';
      const options = availableLevels(m, b, log, { ...opts, libraryLeft: m.part ? this.libraryLeft(m.part, current, log).length : 0, rhythmic: verify.beats.find((x) => x.beat === m.beat)?.rhythmic, cardStaged: !!m.part && ((opts.card !== false && cardStagedParts(d, m.beat).includes(m.part)) || namedPick(d, m.beat, m.part, this.deps.poses) || legCyclePart(d, m.beat, m.part) || throwPart(d, m.beat, m.part) || floorPart(d, m.beat, m.part) || effortPart(d, m.beat, m.part) || spinPart(d, m.beat, m.part) || chairPart(d, m.beat, m.part) || fallPart(d, m.beat, m.part) || acroPart(d, m.beat, m.part) || carryPart(d, m.beat, m.part) || handLookPart(d, m.beat, m.part) || clapPart(d, m.beat, m.part) || boxPart(d, m.beat, m.part) || instrumentPart(d, m.beat, m.part) || toolPart(d, m.beat, m.part) || swimPart(d, m.beat, m.part) || hopPart(d, m.beat, m.part) || groomPart(d, m.beat, m.part) || ballPart(d, m.beat, m.part) || greetPart(d, m.beat, m.part) || gymPart(d, m.beat, m.part) || tablePart(d, m.beat, m.part) || chorePart(d, m.beat, m.part) || swingPart(d, m.beat, m.part) || doorPart(d, m.beat, m.part) || marchPart(d, m.beat, m.part) || prayPart(d, m.beat, m.part) || phonePart(d, m.beat, m.part) || handToolPart(d, m.beat, m.part) || fishBowPart(d, m.beat, m.part) || boardPart(d, m.beat, m.part) || reactPart(d, m.beat, m.part) || jyPart(d, m.beat, m.part) || fwPart(d, m.beat, m.part) || flwPart(d, m.beat, m.part) || flowPart(d, m.beat, m.part) || mlbPart(d, m.beat, m.part) || stairPart(d, m.beat, m.part)), ...this.engineGuard(d, b, m.part, opts) });
      avail.push(options);
      if (options.length < 2) return; // nothing left to choose (keep): no question
      const bs = d.plan.script?.beats[m.beat];
      const lib = m.part ? getPose(m.part, current) : undefined;
      const vb = verify.beats.find((x) => x.beat === m.beat);
      const subject = m.part
        ? `the ${PART_WORD[m.part]}: director's note ${quote(bs?.body[m.part] ?? '')}; staged with ${lib?.description.startsWith('custom') || lib?.description.startsWith('reference') ? 'a custom pose' : `the library pose '${current}' (${lib?.description ?? '?'})`}; in the render it is ${vb?.measured?.[m.part] ?? '?'}`
        : `the whole beat (${m.kind})`;
      qs.push({
        type: 'choice', name: `fix_${k}`,
        instructions: `Beat ${m.beat + 1} (${quote(bs?.action ?? '')}), ${subject}. Failed checks: ${m.evidence}.${log?.levels.length ? ` Already tried without success: ${log.levels.join(', ')}${log.tried.length ? ` (poses ${log.tried.join(', ')})` : ''}.` : ''} How should this be corrected?`,
        choices: options.map((v) => ({ value: v, description: LEVEL_DESCRIPTIONS[v] })),
      });
    });
    const user = [
      `Prompt: ${quote(d.plan.prompt)}`,
      ...(opts.feedback ? [`User feedback: ${quote(opts.feedback)}`] : []),
      ...(opts.history?.length ? [`Earlier feedback: ${opts.history.map(quote).join('; ')}`] : []),
      ...(d.plan.script ? ['Director\'s script:', formatScript(d.plan.script)] : []),
    ].join('\n');
    let by: Record<string, DecisionAnswer> = {};
    if (qs.length) try {
      by = await this.ask('You are the animation supervisor. The rendered animation was checked against the director\'s script and some checks failed. For each mismatch choose the cheapest correction that will actually fix it. Library poses are coarse; signature poses and dance moves often need a custom pose, a reference picture or a repeating pose pair; a wrong or missing direction needs a script rewrite.', user, qs);
    } catch (e) {
      this.deps.log?.(`selfcorrect: level choice failed (${(e as Error).message}); escalating by default`);
    }
    return mism.map((m, k) => {
      const a = by[`fix_${k}`];
      const options = avail[k];
      if (a?.type === 'choice' && options.includes(a.choice as SCLevel)) return { m, level: a.choice as SCLevel, p: a.probabilities.find((x) => x.value === a.choice)?.probability, options };
      return { m, level: options.find((x) => x !== 'keep') ?? 'keep', options };
    });
  }

  async run(input: SequenceDecision, opts0: SelfCorrectOptions = {}): Promise<SelfCorrectResult> {
    const T0 = performance.now();
    this.cost = 0;
    const opts = { rounds: 3, allowReference: !!this.deps.reference, allowScript: !!(this.deps.reviser && this.deps.restage), allowCycle: true, ...opts0 };
    this.fast = opts.fast ?? SC_FAST;
    opts.allowReference &&= !!this.deps.reference;
    opts.allowScript &&= !!(this.deps.reviser && this.deps.restage && input.plan.script);
    let best = clone(input);
    let bestClip = this.compile(best);
    const c0 = this.cost;
    let state = await this.verify(best, bestClip, opts, undefined, 0);
    const rounds: SCRound[] = [{ n: 0, score: state.score, beats: state.beats, global: state.global, corrections: [], accepted: 'initial', allPass: allChecksPass(state.beats, state.global), latencyMs: { correct: 0, capture: state.ms.capture, verify: state.ms.verify, total: performance.now() - T0 }, costUsd: this.cost - c0 }];
    const initial = state;
    let bestRound = 0;
    const logs = new Map<string, AttemptLog>();
    // real-motion fallback: segment beats that do not read as their action are tried from poses (kept if better)
    const weak = opts.segmentFallback === false ? [] : weakSegmentBeats(best, state.beats);
    if (weak.length) {
      const tr = performance.now();
      const cr = this.cost;
      const cand = clone(best);
      cand.beats = cand.beats.map((b) => (weak.includes(b.beatIndex) ? (({ segment: _s, ...rest }) => rest)(b) : b));
      const candClip = this.compile(cand);
      const cv = await this.verify(cand, candClip, opts, state, 0);
      const before = new Map(state.beats.map((b) => [b.beat, b.score]));
      const after = new Map(cv.beats.map((b) => [b.beat, b.score]));
      const g = guardBeats(before, after, weak);
      const baseHard = this.hardFails(bestClip, best, opts.fast ?? SC_FAST);
      for (const j of [...g.accepted]) {
        const solo = mergeAccepted(best, cand, [j]);
        if (this.hardFails(this.compile(solo), solo).some((x) => !baseHard.includes(x))) { g.accepted.splice(g.accepted.indexOf(j), 1); g.rejected.push(j); }
      }
      const corrections: SCCorrection[] = weak.map((j) => ({
        round: 0, beat: j, level: 'poses' as SCLevel, from: best.beats.find((b) => b.beatIndex === j)?.segment?.label ?? 'segment', to: 'poses',
        reason: `real-motion beat does not read as its action (verify ${before.get(j)?.toFixed(2)})`, accepted: g.accepted.includes(j), scoreBefore: before.get(j), scoreAfter: after.get(j),
      }));
      if (g.accepted.length) {
        const merged = g.rejected.length ? mergeAccepted(best, cand, g.accepted) : cand;
        const beatsV = state.beats.map((b) => (g.accepted.includes(b.beat) ? cv.beats.find((x) => x.beat === b.beat)! : b));
        const global = g.rejected.length ? state.global : cv.global;
        best = merged; bestClip = g.rejected.length ? this.compile(merged) : candClip;
        state = { ...state, beats: beatsV, global, score: clipScore(beatsV, global) };
      }
      rounds[0].corrections.push(...corrections);
      rounds[0].latencyMs.correct += performance.now() - tr;
      rounds[0].costUsd += this.cost - cr;
      this.deps.log?.(`selfcorrect: segment fallback on beat(s) ${weak.map((j) => j + 1).join(', ')}: ${g.accepted.length ? `poses kept for ${g.accepted.map((j) => j + 1).join(', ')}` : 'segments kept'}`);
    }
    let stopReason = `${opts.rounds} rounds`;
    for (let r = 1; r <= opts.rounds; r++) {
      if (allChecksPass(state.beats, state.global)) { stopReason = 'all checks pass'; break; }
      const mism = aggregateMismatches(state.beats);
      if (!mism.length && !state.global.some((g) => !g.pass)) { stopReason = 'no mismatches'; break; }
      const tr = performance.now();
      const cr = this.cost;
      // global failures with no beat-level mismatch: the script level for the whole clip
      if (!mism.length) mism.push({ beat: best.beats[best.beats.length - 1].beatIndex, kind: 'feedback', severity: 0.5, checks: state.global.filter((g) => !g.pass).map((g) => g.id), evidence: state.global.filter((g) => !g.pass).map((g) => `${g.label} -> no (${g.p.toFixed(2)})`).join('; ') });
      const plan = await this.chooseLevels(best, mism.slice(0, 8), logs, opts, state);
      const corrections: SCCorrection[] = [];
      let cand = clone(best);
      const changed = new Set<number>();
      const scriptItems = plan.filter((x) => x.level === 'script');
      let scriptRound = false;
      if (scriptItems.length) {
        // structural: one reviser call with the frames + mismatch list; part-level fixes wait for the next round
        const res = await this.correctScript(best, bestClip, scriptItems.map((x) => x.m), state, opts).catch((e) => {
          this.deps.log?.(`selfcorrect: script level failed: ${(e as Error).message}`);
          return undefined;
        });
        for (const x of scriptItems) {
          bump(logs, x.m, 'script');
          corrections.push({ round: r, beat: x.m.beat, ...(x.m.part ? { part: x.m.part } : {}), level: 'script', reason: x.m.evidence, ...(x.p !== undefined ? { p: x.p } : {}), ...(res ? { to: res.explanation } : { to: 'failed' }) });
        }
        if (res) { cand = res.decision; scriptRound = true; }
      } else {
        // a pose-pair cycle re-poses the whole beat: it goes first and the beat's part fixes wait for the next round
        const cycled = new Set(plan.filter((x) => x.level === 'cycle').map((x) => x.m.beat));
        const ordered = [...plan.filter((x) => x.level === 'cycle'), ...plan.filter((x) => x.level !== 'cycle' && !(cycled.has(x.m.beat) && x.level !== 'keep'))];
        const fast = opts.fast ?? SC_FAST;
        const apply = (x: typeof plan[number], c: Awaited<ReturnType<SelfCorrector['correctOne']>>) => {
          bump(logs, x.m, x.level);
          if (!c) { corrections.push({ round: r, beat: x.m.beat, ...(x.m.part ? { part: x.m.part } : {}), level: x.level, reason: x.m.evidence, to: 'failed', accepted: false }); return false; }
          if (x.p !== undefined) c.correction.p = x.p;
          changed.add(x.m.beat);
          corrections.push(c.correction);
          return true;
        };
        const tryOne = (d: SequenceDecision, x: typeof plan[number]) => this.correctOne(d, x.m, x.level, logs, opts, r, bestClip).catch((e) => {
          this.deps.log?.(`selfcorrect: ${x.level} on beat ${x.m.beat + 1} failed: ${(e as Error).message}`);
          return undefined;
        });
        // fast: the part-level corrections (repick / custom / reference) touch only their own beat, so the beats run in
        // parallel, each beat's corrections in order on top of the cycles; the cycles (a card cycle re-stages the plan's
        // anchor) and the keeps stay serial
        const parallel = fast ? ordered.filter((x) => x.level === 'repick' || x.level === 'custom' || x.level === 'reference') : [];
        for (const x of ordered) {
          if (parallel.includes(x)) continue;
          if (x.level === 'keep') { bump(logs, x.m, 'keep'); corrections.push({ round: r, beat: x.m.beat, ...(x.m.part ? { part: x.m.part } : {}), level: 'keep', reason: x.m.evidence, ...(x.p !== undefined ? { p: x.p } : {}) }); continue; }
          if (changed.has(x.m.beat) && x.level === 'cycle') continue; // one cycle per beat per round
          const c = await tryOne(cand, x);
          if (apply(x, c)) cand = c!.decision;
        }
        if (parallel.length) {
          const byBeat = new Map<number, typeof parallel>();
          for (const x of parallel) byBeat.set(x.m.beat, [...(byBeat.get(x.m.beat) ?? []), x]);
          const base = cand;
          const chains = await Promise.all([...byBeat.entries()].map(async ([beat, xs]) => {
            let d = base;
            const out: [typeof plan[number], Awaited<ReturnType<SelfCorrector['correctOne']>>][] = [];
            for (const x of xs) {
              const c = await tryOne(d, x);
              out.push([x, c]);
              if (c) d = c.decision;
            }
            return { beat, d, out };
          }));
          cand = clone(base);
          for (const ch of chains) {
            for (const [x, c] of ch.out) apply(x, c);
            const nb = ch.d.beats.find((b) => b.beatIndex === ch.beat);
            if (ch.d !== base && nb) cand.beats = cand.beats.map((b) => (b.beatIndex === ch.beat ? nb : b));
          }
        }
      }
      const correctMs = performance.now() - tr;
      if (!changed.size && !scriptRound) {
        rounds.push({ n: r, score: state.score, beats: state.beats, global: state.global, corrections, accepted: 'none', allPass: false, latencyMs: { correct: correctMs, capture: 0, verify: 0, total: performance.now() - tr }, costUsd: this.cost - cr });
        if (corrections.every((c) => c.level === 'keep')) { stopReason = 'the decision model kept the remaining mismatches'; break; }
        continue;
      }
      const candClip = this.compile(cand);
      const cv = await this.verify(cand, candClip, opts, scriptRound ? undefined : state, r);
      let accepted: SCRound['accepted'] = 'none';
      let nextState = state;
      if (scriptRound) {
        const bestHard = this.hardFails(bestClip, best, opts.fast ?? SC_FAST);
        const newHard = this.hardFails(candClip, cand).filter((x) => !bestHard.includes(x));
        const rg = opts.realismGuard ?? REALISM_GUARD;
        const realDrop = rg === false ? 0 : judgeRealism(bestClip).score - judgeRealism(candClip).score;
        const ok = acceptClip(state.score, cv.score) && !newHard.length && (rg === false || realDrop <= rg);
        if (newHard.length) for (const c of corrections) c.reason += ` [rejected: Tier 1 ${newHard.join(', ')}]`;
        if (rg !== false && realDrop > rg) for (const c of corrections) c.reason += ` [rejected: realism -${realDrop.toFixed(2)}]`;
        for (const c of corrections) { c.accepted = ok; c.scoreBefore = state.score; c.scoreAfter = cv.score; }
        if (ok) { best = cand; bestClip = candClip; nextState = cv; accepted = 'all'; bestRound = r; }
      } else {
        const before = new Map(state.beats.map((b) => [b.beat, b.score]));
        const after = new Map(cv.beats.map((b) => [b.beat, b.score]));
        const g = guardBeats(before, after, [...changed]);
        // Tier 1 / realism: a beat whose correction (alone, on top of the best version) adds a hard fail or loses
        // more than the realism guard on that beat is rejected
        const fast = opts.fast ?? SC_FAST;
        const baseHard = this.hardFails(bestClip, best, fast);
        const rg = opts.realismGuard ?? REALISM_GUARD;
        const realOf = (c: HumanoidClip) => {
          const hit = fast ? this.realCache.get(c) : undefined;
          if (hit) return hit;
          let m: Map<number, number>;
          try { m = new Map(realismPerBeat(c).map((x) => [x.beatIndex, x.score])); } catch { m = new Map<number, number>(); }
          if (fast) this.realCache.set(c, m);
          return m;
        };
        const baseReal = rg === false ? undefined : realOf(bestClip);
        // fast: the merge of every score-accepted beat is checked once; it is the version that would ship, so when it
        // adds no hard fail and loses no beat more than the guard, every beat passes (the per-beat checks run only
        // when it fails)
        let mergedPre: { d: SequenceDecision; clip: HumanoidClip } | undefined;
        if (fast && g.accepted.length) {
          const md = g.rejected.length ? mergeAccepted(best, cand, g.accepted) : cand;
          const mc = g.rejected.length ? this.compile(md) : candClip;
          const hard = this.hardFails(mc, md);
          const added = hard.filter((x) => !baseHard.includes(x));
          const mr = baseReal && rg !== false ? realOf(mc) : undefined;
          const drops = g.accepted.some((j) => !!mr && (baseReal!.get(j) ?? 0) - (mr.get(j) ?? 0) > (rg as number));
          if (!added.length && !drops) {
            mergedPre = { d: md, clip: mc };
            this.hardCache.set(mc, hard);
          }
        }
        if (!mergedPre) for (const j of [...g.accepted]) {
          const solo = mergeAccepted(best, cand, [j]);
          const soloClip = this.compile(solo);
          const added = this.hardFails(soloClip, solo).filter((x) => !baseHard.includes(x));
          const drop = baseReal && rg !== false ? (baseReal.get(j) ?? 0) - (realOf(soloClip).get(j) ?? 0) : 0;
          if (added.length || (rg !== false && drop > rg)) {
            g.accepted.splice(g.accepted.indexOf(j), 1);
            g.rejected.push(j);
            for (const c of corrections) if (c.beat === j) c.reason += added.length ? ` [rejected: Tier 1 ${added.join(', ')}]` : ` [rejected: realism -${drop.toFixed(2)}]`;
          }
        }
        for (const c of corrections) {
          if (c.level === 'keep') continue;
          c.scoreBefore = before.get(c.beat);
          c.scoreAfter = after.get(c.beat);
          c.accepted = g.accepted.includes(c.beat) && c.to !== 'failed';
          if (!c.accepted && c.to && c.to !== 'failed') { const log = logs.get(logKey(c)); if (log && !log.tried.includes(c.to)) log.tried.push(c.to); }
        }
        if (g.accepted.length) {
          const merged = mergedPre?.d ?? (g.rejected.length ? mergeAccepted(best, cand, g.accepted) : cand);
          const mergedClip = mergedPre?.clip ?? (g.rejected.length ? this.compile(merged) : candClip);
          // beats keep their own verify; the global checks are re-run on the merged clip
          const beats = state.beats.map((b) => (g.accepted.includes(b.beat) ? cv.beats.find((x) => x.beat === b.beat)! : b));
          let global = cv.global;
          if (g.rejected.length && cv.global.length && this.deps.sheet) {
            const sheet = await this.deps.sheet(mergedClip);
            if (sheet) global = await this.verifyGlobal(merged, sheet, opts.feedback?.trim(), opts.card === false ? undefined : planAnchor(merged.plan));
          }
          const ms = { beats, global, score: clipScore(beats, global), costUsd: 0, ms: cv.ms };
          if (!global.length || acceptClip(state.score, ms.score, -1e-9)) {
            best = merged; bestClip = mergedClip; nextState = ms; bestRound = r;
            accepted = g.rejected.length ? 'partial' : 'all';
          } else for (const c of corrections) c.accepted = false;
        }
      }
      state = nextState;
      rounds.push({
        n: r, score: cv.score, beats: cv.beats, global: cv.global, corrections, accepted, allPass: allChecksPass(cv.beats, cv.global),
        latencyMs: { correct: correctMs, capture: cv.ms.capture, verify: cv.ms.verify, total: performance.now() - tr }, costUsd: this.cost - cr,
      });
      if (r === opts.rounds && allChecksPass(state.beats, state.global)) stopReason = 'all checks pass';
      // fast, without feedback: a round whose corrections were kept ends the loop. On the bench a round after one that
      // kept corrections kept nothing (0 of 17 runs); a round after one that kept nothing often did (6 of 17)
      if ((opts.stopAfterKept ?? ((opts.fast ?? SC_FAST) && !opts.feedback?.trim())) && (accepted === 'all' || accepted === 'partial') && r < opts.rounds && !allChecksPass(state.beats, state.global)) {
        stopReason = `round ${r} kept corrections (fast loop: no further round)`;
        break;
      }
    }
    const levels = Object.fromEntries(SC_LEVELS.map((l) => [l, 0])) as Record<SCLevel, number>;
    const acceptedLevels = { ...levels };
    for (const rd of rounds) for (const c of rd.corrections) { levels[c.level]++; if (c.accepted) acceptedLevels[c.level]++; }
    const report: SelfCorrectReport = {
      rounds, initialScore: initial.score, finalScore: state.score, bestRound, converged: allChecksPass(state.beats, state.global), stopReason,
      levels, acceptedLevels, latencyMs: performance.now() - T0, costUsd: this.cost, ...(opts.feedback ? { feedback: opts.feedback } : {}),
      checks: { before: checkCounts(initial.beats, initial.global), after: checkCounts(state.beats, state.global) },
      final: { beats: state.beats, global: state.global },
      ...(planAnchor(best.plan) && opts.card !== false ? { card: { id: planAnchor(best.plan)!.card.id, name: planAnchor(best.plan)!.card.name } } : {}),
    };
    best.raw = { ...(best.raw as object ?? {}), selfCorrect: { rounds: rounds.length - 1, initialScore: report.initialScore, finalScore: report.finalScore } };
    return { decision: best, clip: bestClip, report };
  }

  /** One part / beat correction (repick, custom, reference, cycle) applied to a copy of `d`. */
  async correctOne(d0: SequenceDecision, m: SCMismatch, level: SCLevel, logs: Map<string, AttemptLog>, opts: SelfCorrectOptions, round: number, clip: HumanoidClip): Promise<{ decision: SequenceDecision; correction: SCCorrection } | undefined> {
    const d = clone(d0);
    const b = d.beats.find((x) => x.beatIndex === m.beat)!;
    const bs = d.plan.script?.beats[m.beat];
    const base: SCCorrection = { round, beat: m.beat, ...(m.part ? { part: m.part } : {}), level, reason: m.evidence };
    const eff = effectivePoses(d).get(m.beat)!;
    const baseJoints = composePose(eff).joints;
    if (level === 'repick' && m.part) {
      const part = m.part;
      const from = b.poses[part];
      const tgt = bs ? this.targetFor(bs, part) : undefined;
      // the library pose itself matches the direction, only the beat's intensity shrank it: play it full size
      const lib = getPose(part, from);
      if (lib && b.intensity?.[part] !== undefined && b.intensity[part]! < 1 && tgt) {
        const own = partAngleError(tgt, measureParams({ ...baseJoints, ...lib.joints } as JointPose));
        if (own.score >= PASS) {
          delete b.intensity[part];
          return { decision: d, correction: { ...base, from, to: from, reason: `${m.evidence}; the pose was played at reduced intensity: now full size` } };
        }
      }
      const left = this.libraryLeft(part, from, logs.get(logKey(m)));
      const sets = buildOptionSets(this.deps.poses);
      // an engine-bound pick (a wave's oscillation, a clap's contact, an aimed point) re-picks only within its own
      // kind: the still-frame verifier cannot see the motion / contact / aim the binding protects (docs/custompose.md)
      const binding = opts.protectEngine !== false ? engineBinding(b, part) : undefined;
      // a touch the beat's words name outright ('blows a kiss' -> hand_to_mouth, 'facepalm' -> hand_to_forehead) is
      // kept: a still frame of a hand at the mouth vs at the chin is a coin flip for the verifier (docs/handface.md)
      if (binding === 'contact' && rulesBeatDecision(`${d.plan.beats.find((x) => x.index === m.beat)?.phrase ?? ''} ${bs?.action ?? ''}`, m.beat, buildOptionSets(this.deps.poses)).poses[part] === from) return undefined;
      const sameKind = (v: string) => !binding || engineBinding({ ...b, poses: { ...b.poses, [part]: v } }, part) === binding;
      const choices = sets[part].filter((o) => left.includes(o.value) && sameKind(o.value));
      if (!choices.length) return undefined;
      // a single candidate (common once the binding filter applies) is taken as is: the Decisions API needs >= 2 choices
      const by = choices.length === 1
        ? { [`b${m.beat}__${part}`]: { type: 'choice' as const, choice: choices[0].value, probabilities: [{ value: choices[0].value, probability: 1 }] } }
        : await this.ask(HUMANOID_PREAMBLE,
          [`Prompt: ${quote(d.plan.prompt)}`, `Beat ${m.beat + 1}: ${quote(bs?.action ?? '')}`, ...(bs ? [`Director's note for the ${PART_LABEL[part]}: ${quote(bs.body[part])}`] : [])].join('\n'),
          [{ type: 'choice', name: `b${m.beat}__${part}`, instructions: `The ${PART_LABEL[part]} was staged with '${from}' and the render does NOT match the director's note (${m.evidence}). Which of these poses stages the note best? (The failed picks are not offered.)`, choices }]);
      const a = by[`b${m.beat}__${part}`];
      if (a?.type !== 'choice' || !left.includes(a.choice)) return undefined;
      b.poses[part] = a.choice;
      b.active = { ...(b.active ?? {}), [part]: true };
      if (b.intensity?.[part] !== undefined) delete b.intensity[part];
      if (b.probabilities) b.probabilities[`b${m.beat}__${part}`] = a.probabilities;
      return { decision: d, correction: { ...base, from, to: a.choice } };
    }
    const guard = opts.protectEngine !== false;
    if (level === 'custom' && m.part && bs) {
      const part = m.part;
      if (guard && engineBinding(b, part)) return undefined;
      let tgt = this.targetFor(bs, part);
      if (!tgt) { await this.ensureTargets(d); tgt = this.targetFor(bs, part); }
      if (!tgt) return undefined;
      const joints = solvePart(part, tgt.params, baseJoints);
      const cp = makeCustomPose(part, joints, bs.body[part], 'custom');
      setCustom(b, part, cp);
      return { decision: d, correction: { ...base, from: eff[part], to: cp.name, reason: `${m.evidence}; custom ${partPhrase(part, tgt.params)} (target confidence ${tgt.meanConfidence.toFixed(2)})` } };
    }
    if (level === 'reference' && bs && (this.deps.reference || this.deps.cardReference)) {
      const desc = referenceDescription(d, m.beat, opts.feedback);
      const restClip = this.compile({ ...d, beats: [] });
      const [basePng] = await this.deps.frames(restClip, [0], 'front34');
      // an anchored beat: the card's reference image of its key pose (cached by card + key)
      const anchor = opts.card === false ? undefined : planAnchor(d.plan);
      const keyId = anchor?.beats[m.beat]?.key;
      const fromCard = anchor && keyId && this.deps.cardReference ? await this.deps.cardReference(anchor.card, keyId, basePng).catch(() => undefined) : undefined;
      if (!fromCard && !this.deps.reference) return undefined;
      const ref = fromCard ?? (await this.deps.reference!(desc, basePng));
      this.cost += ref.costUsd;
      const refParams = measureParams(ref.joints as JointPose);
      // a part mismatch re-poses that part; a whole-beat mismatch (intent / feedback) every directed part (spine first)
      // (a whole-beat re-pose leaves the parts the move card staged)
      const protect = m.part || opts.card === false ? [] : cardStagedParts(d, m.beat);
      if (guard && m.part && engineBinding(b, m.part)) return undefined;
      const parts = m.part ? [m.part] : activeParts(bs, b).map((p) => p.part).filter((p) => !protect.includes(p) && !(guard && engineBinding(b, p))).sort((x, y) => (x === 'spine' ? -1 : y === 'spine' ? 1 : 0));
      if (!parts.length) return undefined;
      let J = baseJoints;
      const names: string[] = [];
      for (const part of parts) {
        const joints = solvePart(part, refParams, J);
        J = { ...J, ...joints } as JointPose;
        const cp = makeCustomPose(part, joints, `${bs.action} ref`, 'reference');
        setCustom(b, part, cp);
        names.push(cp.name);
      }
      return { decision: d, correction: { ...base, from: m.part ? eff[m.part] : parts.map((p) => eff[p]).join(', '), to: names.join(', '), reason: `${m.evidence}; reference image${ref.cached ? ' (cached)' : ''}: ${parts.map((p) => partPhrase(p, refParams)).join('; ')}`, ...(ref.url ? { image: ref.url } : {}) } };
    }
    if (level === 'cycle' && bs) {
      // a beat staged from a move card whose key pose has a card cycle: the cycle is the card's (its reviewed B pose,
      // count, tempo, bounce, overhead circle), not a re-solve from the script text over the card's parts
      const card = opts.card !== false ? await this.cardCycle(d, b.beatIndex) : undefined;
      if (card) return { decision: card.decision, correction: { ...base, from: 'hold', to: card.to, reason: `${m.evidence}; the move card's cycle` } };
      const spec = await this.buildCycle(d, b, bs, opts);
      if (!spec) return undefined;
      b.alternate = spec.alternate;
      for (const [part, cp] of spec.a) setCustom(b, part, cp);
      for (const cp of spec.b) { b.customPoses = [...(b.customPoses ?? []).filter((x) => x.name !== cp.name), cp]; registerCustomPose(cp); }
      return { decision: d, correction: { ...base, from: 'hold', to: `${spec.alternate.count}x ${Object.keys(spec.alternate.poses).map((p) => PART_WORD[p as BodyPart]).join(' + ')} @ ${spec.alternate.periodMs} ms${spec.alternate.bounce ? `, bounce ${spec.alternate.bounce} deg` : ''}`, reason: `${m.evidence}; ${spec.note}` } };
    }
    void clip;
    return undefined;
  }

  /** Stage the card cycle of a card-keyed beat that has none (see the cycle level). */
  async cardCycle(d: SequenceDecision, beatIndex: number): Promise<{ decision: SequenceDecision; to: string } | undefined> {
    const anchor = planAnchor(d.plan);
    const ba = anchor?.beats[beatIndex];
    if (!anchor || !ba?.key || ba.cycle) return undefined;
    const cc = anchor.card.cycles.find((c) => c.a === ba.key || c.b === ba.key);
    if (!cc) return undefined;
    const beats = anchor.beats.map((x, i) => (i === beatIndex ? { key: ba.key, cycle: cc.a === ba.key ? cc.b : cc.a } : x));
    const withCycle = { ...d, plan: { ...d.plan, anchor: { ...anchor, beats } } } as SequenceDecision;
    try {
      const st = await stageCard(withCycle, { callFn: this.deps.callFn, call: this.deps.call, beats: [beatIndex] });
      this.cost += st.costUsd;
      const r = st.report.find((x) => x.beat === beatIndex);
      if (!r?.cycle || r.reverted) return undefined;
      return { decision: st.decision, to: `card cycle ${r.cycle}` };
    } catch (e) {
      this.deps.log?.(`selfcorrect: card cycle for beat ${beatIndex + 1} failed: ${(e as Error).message}`);
      return undefined;
    }
  }

  /**
   * Cycle level (one Decisions call): which parts switch between two positions (every part is asked, held ones too: a
   * gallop's legs are often "hold" in the script), both phases' target angles for every part, the cycle count, tempo
   * and bounce. Moving parts get custom A and B poses; the others keep the beat's pose.
   */
  async buildCycle(d: SequenceDecision, b: BeatDecision, bs: BeatScript, _opts: SelfCorrectOptions): Promise<{ alternate: AlternateSpec; a: [BodyPart, CustomPartPose][]; b: CustomPartPose[]; note: string } | undefined> {
    const parts = BODY_PARTS.map((part) => ({ part, direction: isHoldDirection(bs.body[part]) ? `(no separate note: whatever ${quote(bs.action)} needs)` : bs.body[part] }));
    const qs: DecisionQuestion[] = [
      { type: 'choice', name: 'alt_count', instructions: `Beat ${quote(bs.action)} lasts about ${(bs.endS - bs.startS + bs.holdS).toFixed(1)} s. How many full back-and-forth cycles (A -> B -> A) of the repeated move?`, choices: ALT_COUNTS.map((v) => ({ value: v, description: `${v} cycles` })) },
      { type: 'choice', name: 'alt_tempo', instructions: 'How fast is one full cycle (A -> B -> A)?', choices: Object.entries(ALT_TEMPOS).map(([k, ms]) => ({ value: k, description: `${k}: one cycle every ${(ms / 1000).toFixed(1)} s` })) },
      { type: 'choice', name: 'alt_bounce', instructions: 'Does the body bounce (knees dip) on each step of the repeated move?', choices: Object.keys(ALT_BOUNCES).map((k) => ({ value: k, description: k === 'none' ? 'no bounce' : `${k} bounce` })) },
      ...parts.map(({ part, direction }): DecisionQuestion => ({ type: 'predicate', name: `alt_moves_${part}`, instructions: `${PART_WORD[part]} (${direction}): in this repeated move, does the ${PART_WORD[part]} visibly switch between two clearly different positions (rather than holding one position)?` })),
      ...textParamQuestions(parts, { action: bs.action, prefix: 'A__', phase: 'The move alternates between two positions: answer for the FIRST position (phase A).' }),
      ...textParamQuestions(parts, { action: bs.action, prefix: 'B__', phase: 'The move alternates between two positions: answer for the SECOND position (phase B: the other side / the opposite of phase A).' }),
    ];
    const by = await this.ask(
      'You are a choreographer turning a written dance / rhythmic move into two alternating key poses for an animation engine (pose A, pose B, repeated). Make the two phases clearly different where the move alternates. Left and right are the character\'s own.',
      `Prompt: ${quote(d.plan.prompt)}\nBeat: ${quote(bs.action)} (${bs.intent})\nDirections:\n${parts.map((p) => `- ${PART_WORD[p.part]}: ${p.direction}`).join('\n')}`,
      qs,
    );
    const dist = distOf(by);
    const pick = (n: string, vals: string[], dflt: string) => { const a = by[n]; return a?.type === 'choice' && vals.includes(a.choice) ? a.choice : dflt; };
    const count = Number(pick('alt_count', [...ALT_COUNTS], '4'));
    const tempo = pick('alt_tempo', Object.keys(ALT_TEMPOS), 'medium') as keyof typeof ALT_TEMPOS;
    const bounce = pick('alt_bounce', Object.keys(ALT_BOUNCES), 'none') as keyof typeof ALT_BOUNCES;
    const eff = effectivePoses(d).get(b.beatIndex)!;
    const baseJ = composePose(eff).joints;
    // engine-bound parts (engine-bound.ts) keep their library pose: the cycle never re-poses them
    const bound = (part: BodyPart) => _opts.protectEngine !== false && !!engineBinding(b, part);
    const moving = parts.filter(({ part }) => { const a = by[`alt_moves_${part}`]; return a?.type === 'predicate' && a.probability >= 0.5 && !bound(part); });
    const aPoses: [BodyPart, CustomPartPose][] = [];
    const bPoses: CustomPartPose[] = [];
    const alt: Partial<Record<BodyPart, string>> = {};
    const moved: string[] = [];
    // spine first (the arms are solved against the torso), then the rest
    const order = [...moving].sort((x, y) => (x.part === 'spine' ? -1 : y.part === 'spine' ? 1 : 0));
    let aJ = { ...baseJ } as JointPose, bJ = { ...baseJ } as JointPose;
    for (const { part } of order) {
      const ja = solvePart(part, partTargetFromAnswers(part, dist, 'A__').params, aJ);
      const jb = solvePart(part, partTargetFromAnswers(part, dist, 'B__').params, bJ);
      aJ = { ...aJ, ...ja } as JointPose;
      bJ = { ...bJ, ...jb } as JointPose;
      const ca = makeCustomPose(part, ja, `${bs.action} ${part} A`, 'custom');
      const cb = makeCustomPose(part, jb, `${bs.action} ${part} B`, 'custom');
      if (ca.name === cb.name) continue;
      aPoses.push([part, ca]);
      bPoses.push(cb);
      alt[part] = cb.name;
      moved.push(PART_WORD[part]);
    }
    if (!Object.keys(alt).length) {
      if (bound('legs')) return undefined;
      // nothing alternates by the answers: the legs alternate as a mirrored stance (the most common rhythmic move)
      const ja = solvePart('legs', partTargetFromAnswers('legs', dist, 'A__').params, baseJ);
      const mirrored: Partial<Record<JointName, Euler>> = {};
      for (const [j, e] of Object.entries(ja) as [JointName, Euler][]) {
        const mj = (j.startsWith('l_') ? `r_${j.slice(2)}` : j.startsWith('r_') ? `l_${j.slice(2)}` : j) as JointName;
        mirrored[mj] = [e[0], -e[1] + 0, -e[2] + 0];
      }
      const ca = makeCustomPose('legs', ja, `${bs.action} legs A`, 'custom');
      const cb = makeCustomPose('legs', mirrored, `${bs.action} legs B`, 'custom');
      if (ca.name === cb.name) return undefined;
      aPoses.push(['legs', ca]);
      bPoses.push(cb);
      alt.legs = cb.name;
      moved.push('legs (mirrored)');
    }
    const alternate = normalizeAlternate({ poses: alt, count, periodMs: ALT_TEMPOS[tempo], bounce: ALT_BOUNCES[bounce] });
    return { alternate, a: aPoses, b: bPoses, note: `alternating ${moved.join(', ')}; ${count} cycles, ${tempo}, bounce ${bounce}` };
  }

  /** Script level: the reviser sees the frames + the mismatch list; re-staged, kept beats keep their decisions. */
  async correctScript(best: SequenceDecision, clip: HumanoidClip, mism: SCMismatch[], state: VerifyState, opts: SelfCorrectOptions): Promise<{ decision: SequenceDecision; explanation: string } | undefined> {
    const reviser = this.deps.reviser, restage = this.deps.restage;
    if (!reviser || !restage || !best.plan.script) return undefined;
    const images: Buffer[] = [];
    const sheet = this.deps.sheet ? await this.deps.sheet(clip) : undefined;
    if (sheet) images.push(sheet);
    const moments = keyMoments(clip, best.beats);
    const times = best.beats.map((b) => moments.get(b.beatIndex)![0]);
    images.push(...(await this.deps.frames(clip, times, 'front34')));
    const notes = [
      ...state.beats.flatMap((b) => b.checks.filter((c) => !c.pass).map((c) => `beat ${b.beat + 1}: ${c.label} -> NO (${c.kind === 'angle' ? c.detail : c.p.toFixed(2)})`)),
      ...state.global.filter((g) => !g.pass).map((g) => `whole clip: ${g.label} -> NO (${g.p.toFixed(2)})`),
      ...state.beats.map((b) => {
        const bs = best.plan.script?.beats[b.beat];
        return `beat ${b.beat + 1} as rendered: ${Object.entries(b.measured ?? {}).map(([p, ph]) => `${PART_WORD[p as BodyPart]} ${ph}${bs && isHoldDirection(bs.body[p as BodyPart]) ? ' (held from the previous beat)' : ''}`).join('; ')}`;
      }),
    ];
    const fb = opts.feedback?.trim();
    const feedback = [
      fb ? `User feedback: ${fb}.` : '',
      'A visual check of the RENDERED animation (images attached: first the contact sheet, then one frame per beat at its key pose, in order) found these problems:',
      ...mism.map((m) => `- beat ${m.beat + 1}${m.part ? ` ${PART_WORD[m.part]}` : ''}: ${m.evidence}`),
      'Rewrite only the directions that cannot be staged as written or do not deliver what the prompt / feedback asks for; describe signature poses concretely (which arm, how high, which direction).',
    ].filter(Boolean).join('\n');
    const rev = await reviser.revise({ plan: best.plan, feedback, targetBeats: [...new Set(mism.map((m) => m.beat))], history: opts.history, visual: { images, notes } });
    const fresh = await restage(rev.plan);
    const decision = mergeRestaged(best, fresh, rev);
    decision.plan = { ...fresh.plan, script: rev.script, beats: rev.plan.beats, ...(planAnchor(rev.plan) ? { anchor: planAnchor(rev.plan) } : {}) } as BeatPlan;
    decision.prompt = rev.plan.prompt;
    if (planAnchor(decision.plan) && opts.card !== false) {
      // stage the move card on the rewritten beats (key poses, cycles); kept beats keep theirs
      try {
        const st = await stageCard(decision, { callFn: this.deps.callFn, call: this.deps.call, beats: decision.beats.map((b) => b.beatIndex).filter((i) => !rev.kept.includes(i)) });
        this.cost += st.costUsd;
        return { decision: st.decision, explanation: rev.explanation || 'script revised' };
      } catch (e) {
        this.deps.log?.(`selfcorrect: card staging after the script level failed: ${(e as Error).message}`);
      }
    }
    this.cost += rev.stats.costUsd + (fresh.costUsd ?? 0);
    // kept beats keep their corrections (custom poses / cycles travel with the remapped decision)
    return { decision, explanation: rev.explanation || 'script revised' };
  }
}

function setCustom(b: BeatDecision, part: BodyPart, cp: CustomPartPose) {
  registerCustomPose(cp);
  b.customPoses = [...(b.customPoses ?? []).filter((x) => x.name !== cp.name), cp];
  b.poses[part] = cp.name;
  b.active = { ...(b.active ?? {}), [part]: true };
  if (b.intensity?.[part] !== undefined) delete b.intensity[part];
}

/** Full-body description of a beat's key pose for the reference image. */
export function referenceDescription(d: SequenceDecision, beat: number, feedback?: string): string {
  const bs = d.plan.script?.beats[beat];
  const anchor = planAnchor(d.plan);
  const k = anchor ? keyPose(anchor.card, anchor.beats[beat]?.key) : undefined;
  if (anchor && k) {
    // the card's precise geometry leads (the script's notes may be the thing that is wrong)
    return `the "${k.name}" key pose of ${anchor.card.name}: ${k.summary} Head: ${k.body.head}. Torso: ${k.body.spine}. Its own LEFT arm: ${k.body.left_arm}. Its own RIGHT arm: ${k.body.right_arm}. Legs: ${k.body.legs}${feedback ? ` (director's note: ${feedback})` : ''}`;
  }
  if (!bs) return d.plan.beats.find((b) => b.index === beat)?.phrase ?? d.plan.prompt;
  const dirs = BODY_PARTS.filter((p) => !isHoldDirection(bs.body[p])).map((p) => `${PART_WORD[p]} ${bs.body[p]}`).join('; ');
  // the action and the prompt lead (the image model knows signature poses); the script's notes are only hints
  return `the recognisable key pose of "${bs.action}" in "${d.plan.prompt}"${feedback ? ` (director's note: ${feedback})` : ''}; rough notes: ${dirs}`;
}

const logKey = (m: { beat: number; part?: BodyPart }) => `${m.beat}:${m.part ?? '*'}`;
function bump(logs: Map<string, AttemptLog>, m: { beat: number; part?: BodyPart }, level: SCLevel) {
  const k = logKey(m);
  const l = logs.get(k) ?? { levels: [], tried: [] };
  l.levels.push(level);
  logs.set(k, l);
}
function distOf(by: Record<string, DecisionAnswer>): Record<string, { value: string; probability: number }[]> {
  const out: Record<string, { value: string; probability: number }[]> = {};
  for (const [n, a] of Object.entries(by)) if (a.type === 'choice') out[n] = a.probabilities.length ? a.probabilities : [{ value: a.choice, probability: 1 }];
  return out;
}

export { restJoints };
export type { CompiledClip };
