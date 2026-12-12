// Model B (System 1): Decisions API realism judge over a compact numeric motion summary (input_json), optionally
// with the stick-figure contact sheet. One call returns a 5-level realism score plus five predicates.
import { callDecisions, type CallOptions, type ContentPart, type DecisionQuestion, type DecisionsRequest, toDataUrl } from '../../decide/client.js';
import type { JointName, JointSample } from '../types.js';
import { FEATURE_INDEX, kinematics, type WindowFeatures } from './features.js';
import type { FeatureRef } from './model.js';
import { REALISM_FLAGS, type RealismFlag } from './explain.js';

export const REALISM_LEVELS = [
  { label: 'robotic_keyframed_puppet', description: 'Pose-to-pose puppet: long frozen holds, linear snaps between poses, all joints start and stop together, no idle motion.' },
  { label: 'stiff_animation', description: 'Clearly animated: eased transitions but frozen holds or lockstep joints; little weight shift or follow-through.' },
  { label: 'decent_hand_animation', description: 'Competent keyframe animation: mostly continuous, some overlap, but holds or timing still look authored.' },
  { label: 'polished_near_mocap', description: 'Polished: continuous micro-motion, staggered onsets, bell-shaped speed profiles; a few tells remain.' },
  { label: 'indistinguishable_from_mocap', description: 'Indistinguishable from motion capture: never fully still, natural speed variation, weight shifts, overlapping action.' },
];

export const REALISM_PREDICATES: Record<RealismFlag, string> = {
  frozen_holds: 'The body (or a whole limb group) comes to a complete, perfectly frozen stop for a noticeable time (real people keep swaying and breathing).',
  robotic_lockstep: 'Different joints start, peak and stop their movements at the same instants, as if driven by one shared timeline (no overlapping action).',
  linear_snaps: 'Movements jump to full speed or stop dead within a frame or two, or cruise at constant speed (linear interpolation).',
  unnatural_speed: 'Limb speeds are implausible for a human doing this: too fast, too uniform, or far too slow.',
  lacks_weight_shift: 'There is no weight shift: the hips stay fixed over the feet with no sway or bob.',
};

/** Speed groups sketched in the summary. */
const SKETCH: Record<string, JointName[]> = {
  l_wrist: ['l_wrist'], r_wrist: ['r_wrist'], l_elbow: ['l_elbow'], r_elbow: ['r_elbow'],
  head: ['head'], chest: ['chest'], hips: ['hips'], l_ankle: ['l_ankle'], r_ankle: ['r_ankle'],
};

const sig = (x: number) => (Math.abs(x) >= 100 ? Math.round(x) : Number(x.toPrecision(3)));

/** Compact numeric summary: features (+ optional real-mocap reference ranges) and a 10 Hz per-joint speed sketch. */
export function motionSummary(samples: JointSample[], wf: WindowFeatures, refs?: Record<string, FeatureRef>): Record<string, unknown> {
  const K = kinematics(samples);
  const n = K.t.length;
  const step = Math.max(1, Math.round(0.1 / Math.max(1e-3, (K.t[n - 1] - K.t[0]) / Math.max(1, n - 1))));
  const sketch: Record<string, number[]> = {};
  for (const [name, js] of Object.entries(SKETCH)) {
    const out: number[] = [];
    for (let i = 0; i < n; i += step) {
      let s = 0, c = 0;
      for (let k = i; k < Math.min(n, i + step); k++) for (const j of js) { s += K.spd[j][k]; c++; }
      out.push(Math.round((s / Math.max(1, c)) * 100) / 100);
    }
    sketch[name] = out;
  }
  const features: Record<string, { value: number; meaning: string; realP10P50P90?: number[] }> = {};
  for (const [f, v] of Object.entries(wf.values)) {
    const def = FEATURE_INDEX.get(f);
    if (!def || def.excluded) continue;
    features[f] = { value: sig(v), meaning: def.desc };
    if (refs?.[f]) features[f].realP10P50P90 = [sig(refs[f].p10), sig(refs[f].p50), sig(refs[f].p90)];
  }
  return {
    window_s: sig(wf.values.window_s),
    speed_sketch: { units: 'm/s, body frame (travel and turning removed)', sample_hz: Math.round(1 / (step * ((K.t[n - 1] - K.t[0]) / Math.max(1, n - 1)))), joints: sketch },
    features,
  };
}

export interface DecisionsRealismOptions extends CallOptions {
  /** Include real-mocap reference ranges per feature (default true). */
  refs?: boolean;
  /** Contact sheet PNG to attach (variant "json+image"). */
  sheetPng?: Buffer;
}

export function buildRealismRequest(summary: Record<string, unknown>, sheetPng?: Buffer): DecisionsRequest {
  const text = [
    'You are judging whether a short humanoid motion clip is real human motion capture or a keyframed/generated animation.',
    'Judge the MOTION TEXTURE, not the pose choice or what action it is. The JSON gives motion statistics for one window and a per-joint speed sketch (m/s at the given rate).',
    'Typical real motion capture: never fully still (small sway/breathing even in holds), joints start and stop at staggered times, bell-shaped speed bursts, weight shifts and hips bob.',
    'Typical generated animation: frozen holds with exactly zero speed, joints moving in lockstep on one timeline, linear snaps (instant start/stop or constant-speed cruising), no weight shift.',
    sheetPng ? 'The image is a 3x3 contact sheet of stick-figure frames from the same window.' : '',
  ].filter(Boolean).join('\n');
  const content: ContentPart[] = [{ type: 'input_text', text }, { type: 'input_json', data: summary }];
  if (sheetPng) content.push({ type: 'input_image', image_url: toDataUrl({ data: sheetPng }) });
  const questions: DecisionQuestion[] = [
    { type: 'score', name: 'realism', instructions: 'How realistic is this motion, from a robotic keyframed puppet to indistinguishable from motion capture?', levels: REALISM_LEVELS },
    ...REALISM_FLAGS.map((f) => ({ type: 'predicate' as const, name: f, instructions: REALISM_PREDICATES[f] })),
  ];
  return { input: [{ role: 'user', content }], questions, prompt_cache_key: 'humanoid-realism-v1' };
}

export interface DecisionsRealismResult {
  score: number;
  predicates: Partial<Record<RealismFlag, number>>;
  latencyMs: number;
  costUsd: number;
  inputTokens: number;
  model: string;
}

export async function judgeRealismDecisions(samples: JointSample[], wf: WindowFeatures, refs: Record<string, FeatureRef> | undefined, opts: DecisionsRealismOptions = {}): Promise<DecisionsRealismResult> {
  const summary = motionSummary(samples, wf, opts.refs === false ? undefined : refs);
  const res = await callDecisions(buildRealismRequest(summary, opts.sheetPng), opts);
  const r = res.byName.realism;
  const predicates: Partial<Record<RealismFlag, number>> = {};
  for (const f of REALISM_FLAGS) {
    const a = res.byName[f];
    if (a?.type === 'predicate') predicates[f] = a.probability;
  }
  return {
    score: r?.type === 'score' ? r.score : NaN,
    predicates,
    latencyMs: res.latencyMs,
    costUsd: res.costUsd,
    inputTokens: res.usage.input_tokens,
    model: res.model,
  };
}
