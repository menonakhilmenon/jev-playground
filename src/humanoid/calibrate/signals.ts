// Automated judge signals per rated clip (pure). Every signal is oriented "higher = better" (bad-polarity Tier 2
// predicates are inverted), so an AUC above 0.5 means the judge agrees with the person. docs/ratings.md lists them.

/** The judge shape the page and the server share (toClientJudge / HumanoidJudgeDetail both fit). */
export interface JudgeLike {
  tier1?: Array<{ name: string; pass: boolean }>;
  tier2?: Array<{ name: string; probability: number }>;
  tier3?: { scores?: Record<string, number> };
  reward?: number;
  perBeat?: Array<{ beat: number; score: number }>;
}

export const HARD_CHECKS_FOR_SIGNALS = ['floor_penetration', 'limb_through_body', 'bone_length_stability', 'anatomically_impossible']; // = HUMANOID_HARD_CHECKS (kept literal: this file is browser-safe)

export const T3_AXES = ['prompt_adherence', 'naturalness', 'weight_and_balance', 'timing_and_spacing', 'expressiveness'] as const;

/** Signal names, in report order. */
export const SIGNALS = [
  'reward',
  'tier1_pass_rate', 'tier1_no_hard_fail',
  't2_matches_prompt', 't2_beat_adherence', 't2_beat_min', 't2_not_pose_unnatural', 't2_not_off_balance', 't2_not_limb_through_body',
  ...T3_AXES.map((a) => `t3_${a}`), 't3_mean',
  'realism_tree', 'realism_logit',
  'scorecard_headline',
  // beat-attached ratings only: the same judges restricted to the rated beats
  'beat_t2_shows', 'beat_score', 'beat_realism',
] as const;
export type SignalName = (typeof SIGNALS)[number];
export type Signals = Partial<Record<SignalName, number>>;

export const SIGNAL_LABEL: Record<SignalName, string> = {
  reward: 'combined judge reward',
  tier1_pass_rate: 'Tier 1 checks passed (fraction)',
  tier1_no_hard_fail: 'Tier 1 no hard fail (0/1)',
  t2_matches_prompt: 'Tier 2 matches_prompt',
  t2_beat_adherence: 'Tier 2 per-beat "shows X" (mean)',
  t2_beat_min: 'Tier 2 per-beat "shows X" (worst beat)',
  t2_not_pose_unnatural: 'Tier 2 1 - pose_unnatural',
  t2_not_off_balance: 'Tier 2 1 - off_balance',
  t2_not_limb_through_body: 'Tier 2 1 - limb_through_body',
  t3_prompt_adherence: 'Tier 3 prompt_adherence (1-5)',
  t3_naturalness: 'Tier 3 naturalness (1-5)',
  t3_weight_and_balance: 'Tier 3 weight_and_balance (1-5)',
  t3_timing_and_spacing: 'Tier 3 timing_and_spacing (1-5)',
  t3_expressiveness: 'Tier 3 expressiveness (1-5)',
  t3_mean: 'Tier 3 rubric mean',
  realism_tree: 'realism tree judge (0-1)',
  realism_logit: 'realism tree logit',
  scorecard_headline: 'mocap scorecard headline (eval-set prompts only)',
  beat_t2_shows: 'rated beats: Tier 2 "shows X"',
  beat_score: 'rated beats: per-beat judge score',
  beat_realism: 'rated beats: realism per beat',
};

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);

/** Signals from a judge result (+ realism / scorecard when known). `beats` restricts the beat_* signals. */
export function judgeSignals(j: JudgeLike | undefined, extra: { realism?: { score: number; logit: number; perBeat?: { beat: number; score: number }[] }; scorecard?: number; beats?: number[] } = {}): Signals {
  const s: Signals = {};
  if (j) {
    if (typeof j.reward === 'number') s.reward = j.reward;
    const t1 = j.tier1 ?? [];
    if (t1.length) {
      s.tier1_pass_rate = t1.filter((c) => c.pass).length / t1.length;
      s.tier1_no_hard_fail = t1.some((c) => !c.pass && HARD_CHECKS_FOR_SIGNALS.includes(c.name)) ? 0 : 1;
    }
    const t2 = j.tier2 ?? [];
    const p = (n: string) => t2.find((x) => x.name === n)?.probability;
    const mp = p('matches_prompt');
    if (mp !== undefined) s.t2_matches_prompt = mp;
    const beatP = t2.filter((x) => /^beat_\d+_shows$/.test(x.name));
    if (beatP.length) {
      s.t2_beat_adherence = mean(beatP.map((x) => x.probability));
      s.t2_beat_min = Math.min(...beatP.map((x) => x.probability));
    }
    for (const [name, key] of [['pose_unnatural', 't2_not_pose_unnatural'], ['off_balance', 't2_not_off_balance'], ['limb_through_body', 't2_not_limb_through_body']] as const) {
      const v = p(name);
      if (v !== undefined) s[key] = 1 - v;
    }
    const sc = j.tier3?.scores;
    if (sc) {
      const vals: number[] = [];
      for (const a of T3_AXES) if (typeof sc[a] === 'number') { s[`t3_${a}`] = sc[a]; vals.push(sc[a]); }
      if (vals.length) s.t3_mean = mean(vals);
    }
    if (extra.beats?.length) {
      const shows = extra.beats.map((b) => p(`beat_${b}_shows`)).filter((v): v is number => v !== undefined);
      if (shows.length) s.beat_t2_shows = mean(shows);
      const pb = extra.beats.map((b) => j.perBeat?.find((x) => x.beat === b)?.score).filter((v): v is number => v !== undefined);
      if (pb.length) s.beat_score = mean(pb);
    }
  }
  if (extra.realism) {
    s.realism_tree = extra.realism.score;
    s.realism_logit = extra.realism.logit;
    if (extra.beats?.length && extra.realism.perBeat) {
      const rb = extra.beats.map((b) => extra.realism!.perBeat!.find((x) => x.beat === b)?.score).filter((v): v is number => v !== undefined);
      if (rb.length) s.beat_realism = mean(rb);
    }
  }
  if (typeof extra.scorecard === 'number' && Number.isFinite(extra.scorecard)) s.scorecard_headline = extra.scorecard;
  return s;
}

/** Which judge signals are meant to track which human axis (for the report's "expected" column). */
export const EXPECTED_FOR_AXIS: Record<string, SignalName[]> = {
  thumb: ['reward', 't3_mean', 't2_matches_prompt'],
  matches: ['t2_matches_prompt', 't2_beat_adherence', 't3_prompt_adherence'],
  natural: ['t3_naturalness', 'realism_tree', 'tier1_pass_rate', 't2_not_pose_unnatural'],
  character: ['t3_expressiveness', 't3_timing_and_spacing'],
};
