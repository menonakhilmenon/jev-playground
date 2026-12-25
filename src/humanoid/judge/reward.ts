// Reward for humanoid clips. Same pattern and constants as src/judge/reward.ts (weights 0.4/0.2/0.4, hard-fail cap),
// but with the humanoid hard checks, predicate polarities and rubric keys.
import type { CheckResult, Tier2Result } from '../../types.js';
import { HARD_FAIL_CAP, REWARD_WEIGHTS } from '../../judge/reward.js';
import type { BeatRange } from './beats.js';
import { HUMANOID_HARD_CHECKS, type HumanoidCheckResult } from './checks.js';
import { beatPredicateName, humanoidTier2Goodness } from './tier2.js';
import { type BeatVerdict, type HumanoidCritique, meanHumanoidRubric } from './tier3.js';

export { HARD_FAIL_CAP, REWARD_WEIGHTS };

const isHard = (c: CheckResult) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name);

export function combineHumanoidReward(tier1: CheckResult[], tier2?: Tier2Result[], tier3?: { scores: Record<string, number> }, extra: { moveReference?: number } = {}): number {
  const parts: Array<{ w: number; v: number }> = [];
  if (tier1.length) parts.push({ w: REWARD_WEIGHTS.tier1, v: tier1.filter((c) => c.pass).length / tier1.length });
  const g2 = tier2 ? humanoidTier2Goodness(tier2) : undefined;
  if (g2 !== undefined) parts.push({ w: REWARD_WEIGHTS.tier2, v: g2 });
  const m3 = tier3 ? meanHumanoidRubric(tier3.scores) : undefined;
  if (m3 !== undefined) parts.push({ w: REWARD_WEIGHTS.tier3, v: (m3 - 1) / 4 });
  const wSum = parts.reduce((a, p) => a + p.w, 0);
  let reward = wSum > 0 ? parts.reduce((a, p) => a + p.w * p.v, 0) / wSum : 0;
  if (tier1.some((c) => !c.pass && isHard(c))) reward = Math.min(reward, HARD_FAIL_CAP);
  // Intent gate: Tier 2 `matches_prompt` is the only signal that compares the render to the user's REQUEST (per-beat
  // adherence checks the script's own phrases, which is circular). Averaged in, it carries ~2-3% of the reward, so a
  // clip that misses the request (the user's "do the gangnam style" session: 0.21-0.29) still scored 0.60-0.68.
  // See docs/ratings.md / out/ratings/bootstrap.md.
  const match = tier2?.find((r) => r.name === 'matches_prompt')?.probability;
  if (match !== undefined && match < INTENT_GATE_THRESHOLD) reward = Math.min(reward, INTENT_GATE_CAP);
  // Move gate (docs/anchor.md): for a prompt naming a known move, the reference-aware check (judge/reference.ts: told
  // what the REAL move looks like) is blended in and gates the reward like the intent gate: a clip that does not look
  // like the real move cannot score as "fine". Absent for every other prompt (the reward is unchanged there).
  const ref = extra.moveReference;
  if (ref !== undefined && Number.isFinite(ref)) {
    reward = (1 - MOVE_REFERENCE_WEIGHT) * reward + MOVE_REFERENCE_WEIGHT * ref;
    if (ref < MOVE_GATE_THRESHOLD) reward = Math.min(reward, MOVE_GATE_CAP);
  }
  return Math.min(1, Math.max(0, reward));
}

/** Weight of the reference-aware move score in the reward when the prompt names a known move. */
export const MOVE_REFERENCE_WEIGHT = 0.25;
/** Below this move-reference score the clip does not look like the named move. */
/** = MOVE_REFERENCE_PASS (judge/reference.ts; calibration there). */
export const MOVE_GATE_THRESHOLD = 0.3;
/** Reward ceiling for a clip that does not look like the named move (same cap as the intent gate). */
export const MOVE_GATE_CAP = 0.4;

/** Below this P(matches_prompt) the clip is treated as not doing what was asked. */
export const INTENT_GATE_THRESHOLD = 0.5;
/** Reward ceiling for a clip that misses the request, however clean its physics and rubric look. */
export const INTENT_GATE_CAP = 0.4;

export interface BeatScore {
  beat: number;
  tRange: [number, number];
  phrase?: string;
  /** 0..1 combined with the same tier weights over the components available for this beat. */
  score: number;
  /** Fraction of Tier 1 checks with no offender in this beat. */
  tier1: number;
  /** P(beat_i_shows) from Tier 2. */
  tier2?: number;
  /** Tier 3 verdict (1 ok, 0 not ok; 0.75 if ok but a critique bullet targets the beat). */
  tier3?: number;
  /** Failed check names, the Tier 3 beat issue and critique bullets that point at this beat. */
  issues: string[];
}

/**
 * Per-beat credit so a learner can update individual beat decisions. Hard-check failures in a beat cap it at HARD_FAIL_CAP.
 * opts.tier3Score false: the Tier 3 verdicts and bullets stay in `tier3` and `issues` (the UI) but not in `score`
 * (a Tier 3 model whose per-beat verdicts are not validated: HUMANOID_TIER3=luna, docs/gen-bench.md).
 */
export function perBeatScores(beats: BeatRange[], tier1: HumanoidCheckResult[], tier2?: Tier2Result[], verdicts?: BeatVerdict[], bullets: HumanoidCritique[] = [], opts: { tier3Score?: boolean } = {}): BeatScore[] {
  const t3InScore = opts.tier3Score ?? true;
  return beats.map((b) => {
    const failed = tier1.filter((c) => !c.pass && c.beats?.includes(b.index));
    const t1 = tier1.length ? 1 - failed.length / tier1.length : 1;
    const t2 = tier2?.find((r) => r.name === beatPredicateName(b.index))?.probability;
    const v = verdicts?.find((x) => x.beat === b.index);
    const mine = bullets.filter((x) => x.beat === b.index);
    const t3 = v ? (v.ok ? (mine.length ? 0.75 : 1) : 0) : undefined;
    const parts: Array<[number, number | undefined]> = [[REWARD_WEIGHTS.tier1, t1], [REWARD_WEIGHTS.tier2, t2], [REWARD_WEIGHTS.tier3, t3InScore ? t3 : undefined]];
    const avail = parts.filter((p): p is [number, number] => p[1] !== undefined);
    let score = avail.reduce((a, [w, x]) => a + w * x, 0) / avail.reduce((a, [w]) => a + w, 0);
    if (failed.some(isHard)) score = Math.min(score, HARD_FAIL_CAP);
    return {
      beat: b.index,
      tRange: [Math.round(b.t0), Math.round(b.t1)],
      phrase: b.phrase,
      score,
      tier1: t1,
      tier2: t2,
      tier3: t3,
      issues: [
        ...failed.map((c) => c.name),
        ...(v && !v.ok && v.issue ? [v.issue] : []),
        ...mine.map((x) => `${x.bodyPart}: ${x.issue}${x.fix ? ` -> ${x.fix}` : ''}`),
      ],
    };
  });
}
