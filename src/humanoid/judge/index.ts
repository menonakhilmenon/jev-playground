// Humanoid judge entry point: Tier 1 (code) always; Tier 2 (Decisions predicates) and Tier 3 (VLM rubric)
// concurrently, tolerant of API failures. Without a sheetPng the stick-figure renderer is the fallback sheet.
import type { HumanoidClip, HumanoidJudgeResult, JointTrace, SequenceDecision, BodyPart } from '../types.js';
import { beatRanges } from './beats.js';
import { type CheckOptions, type HumanoidCheckResult, runHumanoidChecks } from './checks.js';
import { type BeatScore, combineHumanoidReward, perBeatScores } from './reward.js';
import { renderStickSheet, STICK_SHEET_NOTE } from './stick.js';
import { type HumanoidTier2Options, type HumanoidTier2Run, runHumanoidTier2 } from './tier2.js';
import { type HumanoidTier3Detail, runHumanoidTier3, type Tier3Options } from './tier3.js';
import { judgeRealism, type RealismResult } from '../realism/index.js';
import { runMoveReference, type MoveReferenceOptions } from './reference.js';
import type { MoveCard, MoveReferenceResult } from '../anchor/types.js';

export interface HumanoidJudgeInputs {
  clip: HumanoidClip;
  /** Sampled at >= 30/s of clip (recommendedSampleCount). t in ms. */
  trace: JointTrace;
  decision?: SequenceDecision;
  /** 3x3 contact sheet, tiles labeled `t=…ms · beat i`. If absent and a VLM tier runs, a stick sheet is rendered. */
  sheetPng?: Buffer;
  /** Description of how the sheet is rendered (defaults to STICK_SHEET_NOTE for the fallback sheet). */
  sheetNote?: string;
  poseLibrary?: Partial<Record<BodyPart, string[]>>;
  /** Move card of a prompt that names a known move (docs/anchor.md): adds the reference-aware check. */
  moveCard?: MoveCard;
  /** One frame per anchored beat at its key moment (reference-aware check). */
  keyFrames?: { key: string; png: Buffer }[];
}

export interface HumanoidJudgeOptions {
  /** Default: true when a sheetPng is provided. tier2: true without a sheet renders the stick-figure fallback. */
  tier2?: boolean;
  /** Default false (expensive; sample it). */
  tier3?: boolean;
  tier2Options?: HumanoidTier2Options;
  tier3Options?: Tier3Options;
  checkOptions?: CheckOptions;
  /** Opt-in: add the motion-realism judge (src/humanoid/realism, learned model, free) as `realism`. Does not change `reward`. */
  realism?: boolean;
  /** Reference-aware move check when a moveCard is given (default: on whenever Tier 2 runs). */
  moveReference?: boolean;
  moveReferenceOptions?: MoveReferenceOptions;
}

export interface HumanoidJudgeError { tier: 'tier2' | 'tier3' | 'sheet' | 'reference'; message: string }

export interface HumanoidJudgeDetail extends HumanoidJudgeResult {
  tier1: HumanoidCheckResult[];
  tier2Run?: HumanoidTier2Run;
  tier3?: HumanoidTier3Detail;
  errors: HumanoidJudgeError[];
  /** Tier 2 + Tier 3 estimated cost, USD. */
  costUsd: number;
  perBeat: BeatScore[];
  /** The sheet actually sent to the VLM tiers (provided or rendered fallback). */
  sheetPng?: Buffer;
  sheetSource?: 'provided' | 'stick';
  /** Present only with opts.realism. */
  realism?: RealismResult;
  /** "Looks like the real move" (moveCard given): also blended into and gating `reward`. */
  moveReference?: MoveReferenceResult;
}

export async function judgeHumanoid(input: HumanoidJudgeInputs, opts: HumanoidJudgeOptions = {}): Promise<HumanoidJudgeDetail> {
  const { clip, trace, decision } = input;
  const tier1 = runHumanoidChecks(clip, trace, decision, opts.checkOptions);
  const beats = beatRanges(clip, decision);
  const errors: HumanoidJudgeError[] = [];
  const wantT2 = opts.tier2 ?? !!input.sheetPng;
  const wantT3 = opts.tier3 ?? false;

  let sheetPng = input.sheetPng;
  let sheetNote = input.sheetNote;
  let sheetSource: HumanoidJudgeDetail['sheetSource'] = sheetPng ? 'provided' : undefined;
  if (!sheetPng && (wantT2 || wantT3)) {
    try {
      sheetPng = await renderStickSheet(trace, { beats });
      sheetNote ??= STICK_SHEET_NOTE;
      sheetSource = 'stick';
    } catch (e) {
      errors.push({ tier: 'sheet', message: (e as Error).message });
    }
  }

  const planBeats = decision?.plan.beats ?? [];
  const prompt = decision?.prompt ?? clip.prompt;
  const wantRef = !!input.moveCard && (opts.moveReference ?? wantT2);
  const [t2, t3, ref] = await Promise.all([
    wantT2 && sheetPng
      ? runHumanoidTier2({ prompt, beats: planBeats, sheetNote }, sheetPng, opts.tier2Options).catch((e: Error) => {
          errors.push({ tier: 'tier2', message: e.message });
          return undefined;
        })
      : undefined,
    wantT3
      ? runHumanoidTier3({ ...input, sheetPng, sheetNote }, opts.tier3Options).catch((e: Error) => {
          errors.push({ tier: 'tier3', message: e.message });
          return undefined;
        })
      : undefined,
    wantRef && sheetPng
      ? runMoveReference({ card: input.moveCard!, prompt, sheetPng, sheetNote, keyFrames: input.keyFrames }, opts.moveReferenceOptions).catch((e: Error) => {
          errors.push({ tier: 'reference', message: e.message });
          return undefined;
        })
      : undefined,
  ]);

  return {
    clipId: clip.id,
    tier1,
    tier2: t2?.results,
    tier2Run: t2,
    tier3: t3,
    reward: combineHumanoidReward(tier1, t2?.results, t3, { moveReference: ref?.score }),
    errors,
    costUsd: (t2?.costUsd ?? 0) + (t3?.costUsd ?? 0) + (ref?.costUsd ?? 0),
    perBeat: perBeatScores(beats, tier1, t2?.results, t3?.beats, t3?.bullets),
    sheetPng,
    sheetSource,
    ...(opts.realism ? { realism: judgeRealism(clip, trace) } : {}),
    ...(ref ? { moveReference: ref } : {}),
  };
}

export { beatRanges, beatAt, normalizeTrace, centerOfMass, type BeatRange } from './beats.js';
export { runHumanoidChecks, recommendedSampleCount, LIMITS, HUMANOID_HARD_CHECKS, TOUCH_POSES, AIRBORNE_LEG_POSES, type HumanoidCheckResult, type CheckOptions } from './checks.js';
export { combineHumanoidReward, perBeatScores, REWARD_WEIGHTS, HARD_FAIL_CAP, MOVE_GATE_CAP, MOVE_GATE_THRESHOLD, MOVE_REFERENCE_WEIGHT, type BeatScore } from './reward.js';
export { runMoveReference, moveReferenceQuestions, mapMoveReference, MOVE_REFERENCE_PASS } from './reference.js';
export { renderStickSheet, pickSheetTimes, STICK_SHEET_NOTE, type StickSheetOptions } from './stick.js';
export { runHumanoidTier2, humanoidTier2Goodness, HUMANOID_PREDICATES, beatPredicates, HUMANOID_SHEET_NOTE, type HumanoidTier2Run, type HumanoidTier2Options } from './tier2.js';
export {
  runHumanoidTier3, compareClips, meanHumanoidRubric, numericSummary, HUMANOID_RUBRIC, HUMANOID_RUBRIC_KEYS,
  type HumanoidTier3Detail, type HumanoidCritique, type BeatVerdict, type ClipCandidate, type ClipPairResult, type Tier3Options,
} from './tier3.js';
