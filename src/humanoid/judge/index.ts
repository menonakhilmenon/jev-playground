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
import { combinedScore, type CombinedResult } from './combined.js';
import { judgeRealismV2 } from '../realism/v2.js';
import { HUMANOID_HARD_CHECKS } from './checks.js';
import { buildHumanoidTier2Request, humanoidTier2Goodness } from './tier2.js';
import { defaultJudgeSamples, meanByName, meanOf, requestKey, sampled, type JudgeCache } from './sampling.js';
import { MOVE_REFERENCE_PASS } from './reference.js';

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
  /** Evidence board (videojudge/evidence.ts) for the motion-aware judge; rendered browser-free (stick figures) when absent. */
  videoBoard?: Buffer;
}

/** Clip-level reward: 'combined' (default; docs/judges.md) or 'legacy' (Tier 1/2/3 weighted mean + gates). */
export type RewardMode = 'combined' | 'legacy';
export const defaultRewardMode = (): RewardMode => (process.env.JUDGE_REWARD === 'legacy' ? 'legacy' : 'combined');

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
  /** Which reward `reward` carries (default env JUDGE_REWARD, else 'combined'). Both are always reported. */
  rewardMode?: RewardMode;
  /** Evidence-board motion judge (Decisions API, one call, ~$0.0004). Default: on whenever Tier 2 runs (JUDGE_VIDEO=0 turns it off). */
  video?: boolean;
  /** Tier 3's beat verdicts count in the per-beat credit (default true; false keeps them in the issues / UI only). */
  tier3Credit?: boolean;
  /** Samples per LLM part (Tier 2, video, move reference), averaged (default JUDGE_SAMPLES, else 1). docs/judges.md "Measurement". */
  samples?: number;
  /** Cache of LLM answers keyed by the exact request + sample index (judge/sampling.ts): identical clips get identical answers. */
  cache?: JudgeCache;
}

export interface HumanoidJudgeError { tier: 'tier2' | 'tier3' | 'sheet' | 'reference' | 'video' | 'realism'; message: string }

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
  rewardMode: RewardMode;
  /** The legacy reward (Tier 1/2/3 + gates), always computed. */
  rewardLegacy: number;
  /** The combined judge (intent-gated motion quality), always computed from what ran. */
  combined: CombinedResult;
  /** Motion-realism model v2 (free, ~60 ms). */
  realismV2?: { score: number; logit: number; top: { feature: string; contrib: number; value: number }[] };
  /** Evidence-board judge (opts.video). */
  video?: import('../videojudge/judge.js').VideoAbsoluteResult;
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
  // The evidence-board judge rides along with Tier 2 (same API, ~$0.0004, browser-free stick board) unless disabled
  // (JUDGE_VIDEO=0) or the caller injected a Tier 2 transport (tests / offline): then only on opts.video / JUDGE_VIDEO=1.
  const wantVideo = opts.video ?? (process.env.JUDGE_VIDEO === '1' || (process.env.JUDGE_VIDEO !== '0' && wantT2 && !opts.tier2Options?.fetchImpl));
  const k = opts.samples ?? defaultJudgeSamples();
  const cache = opts.cache;
  const t2ctx = { prompt, beats: planBeats, sheetNote };
  const t2model = opts.tier2Options?.model ?? process.env.DECISIONS_MODEL ?? 'gpt-6-luna';
  const [t2, t3, ref, video] = await Promise.all([
    wantT2 && sheetPng
      ? sampled(requestKey('tier2', sheetPng, JSON.stringify(buildHumanoidTier2Request(t2ctx, Buffer.alloc(0), t2model, opts.tier2Options ?? {}))), k, () => runHumanoidTier2(t2ctx, sheetPng!, opts.tier2Options), cache)
          .then(meanTier2Runs)
          .catch((e: Error) => {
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
      ? sampled(requestKey('moveref', sheetPng, JSON.stringify({ card: input.moveCard, prompt, sheetNote, model: process.env.DECISIONS_MODEL ?? 'gpt-6-luna' }), ...(input.keyFrames ?? []).map((f) => f.png)), k,
          () => runMoveReference({ card: input.moveCard!, prompt, sheetPng: sheetPng!, sheetNote, keyFrames: input.keyFrames }, opts.moveReferenceOptions), cache)
          .then(meanMoveReference)
          .catch((e: Error) => {
            errors.push({ tier: 'reference', message: e.message });
            return undefined;
          })
      : undefined,
    wantVideo ? runVideoJudge(input, prompt, k, cache).catch((e: Error) => { errors.push({ tier: 'video', message: e.message }); return undefined; }) : undefined,
  ]);
  let realismV2: HumanoidJudgeDetail['realismV2'];
  try { const r = judgeRealismV2(clip); realismV2 = { score: r.score, logit: r.logit, top: r.top }; } catch (e) { errors.push({ tier: 'realism', message: (e as Error).message }); }
  const rewardLegacy = combineHumanoidReward(tier1, t2?.results, t3, { moveReference: ref?.score });
  const isHard = (c: HumanoidCheckResult) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name);
  const combined = combinedScore({
    tier1: tier1.length ? tier1.filter((c) => c.pass).length / tier1.length : undefined,
    hardFail: tier1.some(isHard),
    matchesPrompt: t2?.results.find((r) => r.name === 'matches_prompt')?.probability,
    videoIntent: video?.intent,
    videoMotion: video?.motion,
    moveReference: ref?.score,
    realismLogit: realismV2?.logit,
  });
  const rewardMode = opts.rewardMode ?? defaultRewardMode();
  const reward = rewardMode === 'combined' ? combined.score : rewardLegacy;
  const legacyBeats = perBeatScores(beats, tier1, t2?.results, t3?.beats, t3?.bullets, { tier3Score: opts.tier3Credit ?? true });
  // Per-beat credit keeps the legacy per-beat contrast; its level follows the chosen clip reward.
  const ratio = rewardLegacy > 1e-6 ? reward / rewardLegacy : 1;
  const perBeat = rewardMode === 'combined' ? legacyBeats.map((b) => ({ ...b, score: Math.min(1, Math.max(0, b.score * ratio)) })) : legacyBeats;

  return {
    clipId: clip.id,
    tier1,
    tier2: t2?.results,
    tier2Run: t2,
    tier3: t3,
    reward,
    rewardMode,
    rewardLegacy,
    combined,
    ...(realismV2 ? { realismV2 } : {}),
    ...(video ? { video } : {}),
    errors,
    costUsd: (t2?.costUsd ?? 0) + (t3?.costUsd ?? 0) + (ref?.costUsd ?? 0) + (video?.costUsd ?? 0),
    perBeat,
    sheetPng,
    sheetSource,
    ...(opts.realism ? { realism: judgeRealism(clip, trace) } : {}),
    ...(ref ? { moveReference: ref } : {}),
  };
}

/** Evidence-board judge: the given board, else a browser-free stick board from a dense trace. k samples, averaged. */
async function runVideoJudge(input: HumanoidJudgeInputs, prompt: string, k = 1, cache?: JudgeCache) {
  const { videoAbsolute, videoAbsoluteQuestions, VIDEO_ABS_SYSTEM } = await import('../videojudge/judge.js');
  let board = input.videoBoard;
  if (!board) {
    const { evidenceBoard } = await import('../videojudge/evidence.js');
    const { denseTrace } = await import('../realism/augment.js');
    board = (await evidenceBoard(input.clip, denseTrace(input.clip))).png;
  }
  const key = requestKey('video', board, prompt, VIDEO_ABS_SYSTEM, JSON.stringify(videoAbsoluteQuestions(prompt)), process.env.DECISIONS_MODEL ?? 'gpt-6-luna');
  return meanVideo(await sampled(key, k, () => videoAbsolute(prompt, board!), cache));
}

type Tier2RunT = import('./tier2.js').HumanoidTier2Run;
/** Average k Tier 2 runs: per-predicate mean probability; cost summed. One run is returned as is. */
export function meanTier2Runs(runs: Tier2RunT[]): Tier2RunT {
  if (runs.length === 1) return runs[0];
  const results = meanByName(runs.map((r) => r.results)).map((x) => ({ ...x, latencyMs: Math.max(...runs.map((r) => r.latencyMs)) }));
  const nBeats = runs[0].perBeat.length;
  return {
    ...runs[0],
    results,
    goodness: humanoidTier2Goodness(results),
    globalGoodness: humanoidTier2Goodness(results, (n) => !n.startsWith('beat_')),
    perBeat: Array.from({ length: nBeats }, (_, i) => meanOf(runs.map((r) => r.perBeat[i]))),
    latencyMs: Math.max(...runs.map((r) => r.latencyMs)),
    costUsd: runs.reduce((s, r) => s + (r.costUsd ?? 0), 0),
    refusals: [...new Set(runs.flatMap((r) => r.refusals))],
  };
}

type VideoT = import('../videojudge/judge.js').VideoAbsoluteResult;
/** Average k video-judge results (per question, then motion / intent). */
export function meanVideo(rs: VideoT[]): VideoT {
  if (rs.length === 1) return rs[0];
  const names = [...new Set(rs.flatMap((r) => Object.keys(r.scores)))];
  const scores = Object.fromEntries(names.map((n) => [n, meanOf(rs.map((r) => r.scores[n]))!]));
  return { ...rs[0], scores, motion: meanOf(rs.map((r) => r.motion))!, intent: meanOf(rs.map((r) => r.intent))!, costUsd: rs.reduce((s, r) => s + r.costUsd, 0), latencyMs: Math.max(...rs.map((r) => r.latencyMs)) };
}

/** Average k move-reference results. */
export function meanMoveReference(rs: MoveReferenceResult[]): MoveReferenceResult {
  if (rs.length === 1) return rs[0];
  const score = meanOf(rs.map((r) => r.score))!;
  return {
    ...rs[0],
    p: meanOf(rs.map((r) => r.p))!,
    features: rs[0].features.map((f, i) => ({ text: f.text, p: meanOf(rs.map((r) => r.features[i]?.p))! })),
    score,
    pass: score >= MOVE_REFERENCE_PASS,
    costUsd: rs.reduce((s, r) => s + r.costUsd, 0),
    latencyMs: Math.max(...rs.map((r) => r.latencyMs)),
  };
}

export { combinedScore, COMBINED_WEIGHTS, type CombinedResult, type CombinedInputs } from './combined.js';
export { beatRanges, beatAt, normalizeTrace, centerOfMass, type BeatRange } from './beats.js';
export { runHumanoidChecks, recommendedSampleCount, checkFastOn, LIMITS, HUMANOID_HARD_CHECKS, TOUCH_POSES, AIRBORNE_LEG_POSES, type HumanoidCheckResult, type CheckOptions } from './checks.js';
export { combineHumanoidReward, perBeatScores, REWARD_WEIGHTS, HARD_FAIL_CAP, MOVE_GATE_CAP, MOVE_GATE_THRESHOLD, MOVE_REFERENCE_WEIGHT, type BeatScore } from './reward.js';
export { runMoveReference, moveReferenceQuestions, mapMoveReference, MOVE_REFERENCE_PASS } from './reference.js';
export { renderStickSheet, pickSheetTimes, STICK_SHEET_NOTE, type StickSheetOptions } from './stick.js';
export { runHumanoidTier2, humanoidTier2Goodness, HUMANOID_PREDICATES, beatPredicates, HUMANOID_SHEET_NOTE, type HumanoidTier2Run, type HumanoidTier2Options } from './tier2.js';
export {
  runHumanoidTier3, compareClips, meanHumanoidRubric, numericSummary, HUMANOID_RUBRIC, HUMANOID_RUBRIC_KEYS,
  tier3Mode, tier3ModeOptions, tier3ModeCredit, DEFAULT_TIER3_MODE, TIER3_LUNA_MODEL, type Tier3Mode,
  type HumanoidTier3Detail, type HumanoidCritique, type BeatVerdict, type ClipCandidate, type ClipPairResult, type Tier3Options,
} from './tier3.js';
