// Combined judge (docs/judges.md): INTENT gated, then MOTION QUALITY, each part weighted by its measured accuracy on
// the judge meta-benchmark (data/judgebench, scripts/judge-bench.ts).
//
//   intent  = mean of the available request checks: Tier 2 matches_prompt (contact sheet), the evidence-board
//             judge's prompt score (videojudge), and, for a prompt that names a known move, the reference-aware move
//             check (judge/reference.ts, rescaled so its 0.3 pass mark maps to 0.5).
//   motion  = weighted mean of the motion-realism model v2 (realism/v2.ts, logit squashed so generated clips still
//             rank against each other) and the evidence-board judge's motion score.
//   score   = wIntent * intent + wMotion * motion (0.2 / 0.8), then caps: intent below INTENT_GATE -> at most GATE_CAP
//             (a clip that clearly misses the request cannot score well however it moves); a Tier 1 hard fail -> at
//             most HARD_FAIL_CAP. A harder or soft gate cost accuracy on the benchmark (docs/judges.md): the VLM
//             intent reads are noisy (real mocap often scores lower than our clips), so intent is a tiebreak + floor.
//
// Every input is optional; weights renormalise over what is present, so the judge degrades gracefully to the free
// parts (realism v2 + Tier 1) when no API call was made.
import { HARD_FAIL_CAP } from '../../judge/reward.js';

export interface CombinedInputs {
  /** Tier 1 pass fraction 0..1 and whether a hard check failed. */
  tier1?: number;
  hardFail?: boolean;
  /** Tier 2 P(matches_prompt). */
  matchesPrompt?: number;
  /** Evidence-board judge (Decisions API): intent 0..1 and motion 0..1 (videojudge/judge.ts videoAbsolute). */
  videoIntent?: number;
  videoMotion?: number;
  /** Reference-aware move score 0..1 (prompts naming a known move). */
  moveReference?: number;
  /** Realism v2 window-mean logit (realism/v2.ts judgeRealismV2). */
  realismLogit?: number;
}

export interface CombinedWeights {
  intent: number;
  motion: number;
  /** Within intent. */
  matchesPrompt: number;
  videoIntent: number;
  moveReference: number;
  /** Within motion. */
  realism: number;
  videoMotion: number;
  /** Tier 1 pass fraction, a small physics term inside motion. */
  tier1: number;
}

/**
 * Default weights. Set from the benchmark (docs/judges.md "Combined judge"): each component's weight is its
 * accuracy margin over chance on its own axis (acc - 0.5), so a component at chance carries nothing.
 * See COMBINED_WEIGHT_SOURCE for the numbers they were derived from.
 */
export const COMBINED_WEIGHTS: CombinedWeights = {
  intent: 0.2,
  motion: 0.8,
  matchesPrompt: 0.344,
  videoIntent: 0.35,
  moveReference: 0.3,
  realism: 0.289,
  videoMotion: 0.135,
  tier1: 0.134,
};
export const COMBINED_WEIGHT_SOURCE =
  'data/judgebench/report.md (2026-12-13): component weight = macro accuracy - 0.5 on its own axis (Tier 2 matches_prompt 0.844, ' +
  'video intent 0.850, realism v2 0.789, video motion 0.635, Tier 1 0.634; move reference fixed at 0.3, too few pairs). ' +
  'intent/motion 0.2/0.8, gate 0.2 and logit scale 4 chosen by a small grid on the same benchmark (macro 0.91 vs 0.92 best, ' +
  'kept the safety gate).';

/** Intent below this = the clip does not do what was asked: the score is capped at COMBINED_GATE_CAP. */
export const COMBINED_INTENT_GATE = 0.2;
export const COMBINED_GATE_CAP = 0.4;
/** Realism logit scale: sigmoid(logit / REALISM_LOGIT_SCALE). The v2 probability saturates near 0 for every
 * generated clip; the scaled logit keeps ranking them (and real motion still sits near 1). */
export const REALISM_LOGIT_SCALE = 4;

const sig = (x: number) => 1 / (1 + Math.exp(-x));
const fin = (x: number | undefined): x is number => x !== undefined && Number.isFinite(x);

function wmean(parts: Array<[number, number | undefined]>): number | undefined {
  let s = 0, w = 0;
  for (const [wi, v] of parts) if (fin(v) && wi > 0) { s += wi * v; w += wi; }
  return w > 0 ? s / w : undefined;
}

export interface CombinedResult {
  score: number;
  intent?: number;
  motion?: number;
  gated: boolean;
  capped: boolean;
  /** Component values actually used (0..1). */
  parts: Record<string, number>;
}

export function combinedScore(x: CombinedInputs, w: CombinedWeights = COMBINED_WEIGHTS): CombinedResult {
  const parts: Record<string, number> = {};
  const move = fin(x.moveReference) ? Math.min(1, x.moveReference / 0.6) : undefined;
  if (fin(x.matchesPrompt)) parts.matchesPrompt = x.matchesPrompt;
  if (fin(x.videoIntent)) parts.videoIntent = x.videoIntent;
  if (fin(move)) parts.moveReference = move;
  const realism = fin(x.realismLogit) ? sig(x.realismLogit / REALISM_LOGIT_SCALE) : undefined;
  if (fin(realism)) parts.realism = realism;
  if (fin(x.videoMotion)) parts.videoMotion = x.videoMotion;
  if (fin(x.tier1)) parts.tier1 = x.tier1;
  const intent = wmean([[w.matchesPrompt, x.matchesPrompt], [w.videoIntent, x.videoIntent], [w.moveReference, move]]);
  const motion = wmean([[w.realism, realism], [w.videoMotion, x.videoMotion], [w.tier1, x.tier1]]);
  let score = wmean([[w.intent, intent], [w.motion, motion]]) ?? 0;
  const gated = fin(intent) && intent < COMBINED_INTENT_GATE;
  if (gated) score = Math.min(score, COMBINED_GATE_CAP);
  const capped = !!x.hardFail;
  if (capped) score = Math.min(score, HARD_FAIL_CAP);
  return { score: Math.min(1, Math.max(0, score)), intent, motion, gated, capped, parts };
}
