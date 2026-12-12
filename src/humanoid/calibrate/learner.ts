// Learner hook (Node): when HUMAN_REWARD=1 and data/ratings/reward-model.json was fit on >= MIN_RATINGS ratings, the
// bandit's per-beat rewards are blended with the human-aligned reward of the whole clip:
//   score'(beat) = (1 - alpha) * judgeScore(beat) + alpha * P(👍 | judge signals)      alpha = HUMAN_REWARD_ALPHA (0.5)
// The per-beat contrast of the judge is kept (credit assignment); the level moves toward what the person likes.
// Off by default; a missing / too-small / unreadable model is a no-op (returns undefined). docs/ratings.md.
import { existsSync, readFileSync, statSync } from 'node:fs';
import type { HumanoidClip, JointTrace } from '../types.js';
import { humanAlignedReward, MIN_RATINGS, type HumanRewardModel } from './reward.js';
import { judgeSignals, type JudgeLike } from './signals.js';

export const REWARD_MODEL_PATH = new URL('../../../data/ratings/reward-model.json', import.meta.url);

let cached: { mtimeMs: number; model?: HumanRewardModel } | undefined;

/** The fitted model if the flag is on and it is usable (status ok, n >= MIN_RATINGS); re-read when the file changes. */
export function loadHumanReward(env: Record<string, string | undefined> = process.env, path: URL | string = REWARD_MODEL_PATH): HumanRewardModel | undefined {
  if (env.HUMAN_REWARD !== '1' || !existsSync(path)) return undefined;
  try {
    const mtimeMs = statSync(path).mtimeMs;
    if (!cached || cached.mtimeMs !== mtimeMs) cached = { mtimeMs, model: JSON.parse(readFileSync(path, 'utf8')) as HumanRewardModel };
    const m = cached.model;
    return m && m.status === 'ok' && m.n >= MIN_RATINGS ? m : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Per-beat rewards for the bandit with the human-aligned reward blended in, or undefined (use the judge's) when the
 * flag is off or the model is not usable. Computes the realism tree signal when the model uses it.
 */
export function humanRewardPerBeat(
  judge: JudgeLike & { perBeat: Array<{ beat: number; score: number }> },
  clip: HumanoidClip,
  trace?: JointTrace,
  env: Record<string, string | undefined> = process.env,
  realismFn?: (clip: HumanoidClip, trace?: JointTrace) => { score: number; logit: number },
): Array<{ beat: number; score: number }> | undefined {
  const m = loadHumanReward(env);
  if (!m) return undefined;
  let realism: { score: number; logit: number } | undefined;
  if (m.features.includes('realism_tree') && realismFn) {
    try { realism = realismFn(clip, trace); } catch { /* signal missing: the model imputes its mean */ }
  }
  const h = humanAlignedReward(m, judgeSignals(judge, { realism }));
  if (h === undefined) return undefined;
  const alpha = Math.min(1, Math.max(0, Number(env.HUMAN_REWARD_ALPHA ?? 0.5) || 0));
  return judge.perBeat.map((b) => ({ beat: b.beat, score: (1 - alpha) * b.score + alpha * h }));
}
