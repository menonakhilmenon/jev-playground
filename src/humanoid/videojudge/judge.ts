// Motion-aware VLM judges over evidence boards (evidence.ts). Two forms:
//   pairwise (Responses API, gpt-5.5 / gpt-6.3-astra): two boards, one per clip, asked about MOTION qualities, both
//     presentation orders (order-inconsistent answers count as a tie; position bias is measured, not assumed away);
//   absolute (Decisions API): one board, score (1-5) and predicate questions, comparable across clips.
// The contact-sheet judges rewarded readable silhouettes (they preferred posed clips over real mocap 15-2,
// docs/motionlib.md); these prompts explicitly separate "moves like a person" from "big, readable pose".
import { callVision, type Tier3Options, type VisionResult } from '../../judge/tier3.js';
import { estimateCost } from '../../judge/pricing.js';
import { callDecisions, type CallOptions, type DecisionAnswer, type DecisionQuestion } from '../../decide/client.js';
import { BOARD_NOTE } from './evidence.js';

export const MOTION_QUALITIES = {
  weight: 'Which shows more believable weight and balance: the hips and pelvis shift over the feet, the body settles, pushes off and reacts to its own movement?',
  overlap: 'Which has more natural overlapping action and follow-through: body parts start and stop at slightly different times, the head, spine and free arm follow and settle?',
  timing: 'Which has more natural timing: varied speeds and hold lengths, no metronome rhythm, no dead frozen stretches, not unnaturally slow-motion or sped-up?',
  ease: 'Which accelerates and decelerates more naturally: eased starts and stops, no sudden starts or dead stops, no constant-speed sliding between poses?',
  not_stiff: 'Which is less stiff: parts that are not acting stay subtly alive (breathing, small balance adjustments), the body is not a statue between poses?',
  foot_contact: 'Which has better foot contact: planted feet stay planted (no sliding, skating or drifting), steps happen when the body travels, nothing pops or teleports?',
  not_mechanical: 'Which looks less mechanical: less robotic, less keyframed, no jitter or shaking?',
} as const;
export type MotionQuality = keyof typeof MOTION_QUALITIES;
export const MOTION_QUALITY_KEYS = Object.keys(MOTION_QUALITIES) as MotionQuality[];

export const PAIR_KEYS = [...MOTION_QUALITY_KEYS, 'natural', 'matches_prompt', 'overall'] as const;
export type PairKey = (typeof PAIR_KEYS)[number];
export type PairAnswer = '1' | '2' | 'tie';
export type PairVerdict = 'a' | 'b' | 'tie';

const pref = (description: string) => ({ type: 'string', enum: ['1', '2', 'tie'], description });

export const VIDEO_PAIR_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    observations: { type: 'string', description: 'Briefly, what each animation does over time (use the strips, trails and speed curves), before deciding.' },
    ...Object.fromEntries(MOTION_QUALITY_KEYS.map((k) => [k, pref(MOTION_QUALITIES[k])])),
    natural: pref('Overall, which MOVES more like a real person (like motion capture)? Judge the motion over time, not how big, crisp or readable the poses are. A smaller, softer movement that moves like a person beats a large, clean pose that moves like a puppet.'),
    matches_prompt: pref('Which performs the prompt better: the right action, the right hand / body part, every part of the request, in order?'),
    overall: pref('Which would an animation director rather ship for this prompt, weighing both performing the request and moving like a person?'),
    reason: { type: 'string', description: 'One or two sentences.' },
  },
  required: ['observations', ...MOTION_QUALITY_KEYS, 'natural', 'matches_prompt', 'overall', 'reason'],
};

export const VIDEO_PAIR_SYSTEM = [
  'You are a motion-capture supervisor and senior character animator. You compare two animations of the same prompt and judge how they MOVE over time.',
  'Real human motion has weight shifts, overlapping action (parts start and stop at slightly different times), eased accelerations, varied timing, subtle life in idle parts and solid foot contact. Keyframed or broken motion shows synchronised joints, constant-speed moves, dead holds, jitter, sliding feet, pops and unnatural speed.',
  'Do not reward a clip just for big, crisp, readable poses: judge motion quality and prompt performance separately, as asked.',
  'Answer "tie" only when the two are genuinely equivalent on that question.',
].join(' ');

export const VIDEO_ABS_SYSTEM = VIDEO_PAIR_SYSTEM.replace('You compare two animations of the same prompt and judge how they MOVE over time.', 'You judge how one animation MOVES over time.').replace(' Answer "tie" only when the two are genuinely equivalent on that question.', '');

export function videoPairText(prompt: string): string {
  return [`Prompt: ${JSON.stringify(prompt)}.`, 'Image 1 is the evidence board of candidate 1, image 2 the evidence board of candidate 2.', BOARD_NOTE].join('\n');
}

export interface VideoPairOptions extends Tier3Options { /** default 'gpt-5.5' */ model?: string }
export interface VideoPairOrderResult { json: Record<string, string>; model: string; latencyMs: number; costUsd: number }

/** One presentation order: image 1 = first, image 2 = second. Retries transient failures. */
export async function videoPairOnce(prompt: string, first: Buffer, second: Buffer, opts: VideoPairOptions = {}): Promise<VideoPairOrderResult> {
  const model = opts.model ?? 'gpt-5.5';
  let last: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const v: VisionResult = await callVision({ system: VIDEO_PAIR_SYSTEM, text: videoPairText(prompt), images: [first, second], schemaName: 'motion_pair', schema: VIDEO_PAIR_SCHEMA }, { reasoningEffort: 'low', maxOutputTokens: 6000, timeoutMs: 180_000, ...opts, model });
      return { json: v.json as Record<string, string>, model: v.model, latencyMs: v.latencyMs, costUsd: estimateCost(model, v.inputTokens ?? 0, v.outputTokens ?? 0) };
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

/** Map the two orders (ab: image1 = a; ba: image1 = b) to one verdict per key; inconsistent = tie. Pure. */
export function combineOrders(ab: Record<string, string>, ba: Record<string, string>, keys: readonly string[] = PAIR_KEYS): Record<string, PairVerdict> {
  const out: Record<string, PairVerdict> = {};
  for (const k of keys) {
    const o1: PairVerdict = ab[k] === '1' ? 'a' : ab[k] === '2' ? 'b' : 'tie';
    const o2: PairVerdict = ba[k] === '1' ? 'b' : ba[k] === '2' ? 'a' : 'tie';
    out[k] = o1 === o2 ? o1 : 'tie';
  }
  return out;
}

/** Position bias: share of decisive single-order answers that chose image 1. 0.5 = none. Pure. */
export function firstPositionRate(orders: Array<Record<string, string>>, keys: readonly string[] = PAIR_KEYS): { rate: number; n: number } {
  let first = 0, n = 0;
  for (const o of orders) for (const k of keys) { if (o[k] === '1') { first++; n++; } else if (o[k] === '2') n++; }
  return { rate: n ? first / n : NaN, n };
}

// ---------------- absolute (Decisions API) ----------------

const levels = (lo: string, mid: string, hi: string) => [
  { label: '1', description: lo }, { label: '2', description: 'between 1 and 3' }, { label: '3', description: mid }, { label: '4', description: 'between 3 and 5' }, { label: '5', description: hi },
];

export function videoAbsoluteQuestions(prompt: string): DecisionQuestion[] {
  return [
    { type: 'score', name: 'natural', instructions: 'How much does this animation MOVE like a real person (like motion capture), judged from the frames over time, the trails and the speed curves? Ignore how big or readable the poses are.', levels: levels('puppet-like: synchronised, constant-speed or jittery motion, dead holds, sliding or popping', 'plausible but stiff or keyframed in places', 'indistinguishable from motion capture: weight shifts, overlap, eased and varied timing, planted feet') },
    { type: 'score', name: 'weight', instructions: 'Weight and balance: do the hips shift over the feet, does the body settle and push off?', levels: levels('no weight: the pelvis is fixed while the arms move', 'some weight shift', 'clear, believable weight throughout') },
    { type: 'score', name: 'overlap', instructions: 'Overlapping action: do parts start and stop at slightly different times, do the head, spine and free arm follow and settle?', levels: levels('every joint starts and stops together', 'some follow-through', 'rich, natural overlap and follow-through') },
    { type: 'score', name: 'ease', instructions: 'Ease: are accelerations and decelerations eased (bell-shaped speed bumps), without sudden starts, dead stops or constant-speed slides?', levels: levels('linear or snapping', 'mostly eased', 'natural acceleration everywhere') },
    { type: 'score', name: 'timing', instructions: 'Timing: varied move and hold lengths, natural tempo, no frozen stretches, not in slow motion or sped up?', levels: levels('metronomic, frozen or wrong speed', 'acceptable', 'natural, varied timing') },
    { type: 'score', name: 'foot_contact', instructions: 'Foot contact: planted feet stay put, steps when travelling, no sliding, skating, drifting or teleporting?', levels: levels('feet slide or the body pops', 'minor drift', 'solid contact') },
    { type: 'score', name: 'alive', instructions: 'Life: do idle parts stay subtly alive (breathing, small balance adjustments, gaze), or is the body a statue between poses? Jitter or shaking is NOT life.', levels: levels('a statue between poses, or shaking', 'some life', 'alive like a real person') },
    { type: 'score', name: 'prompt', instructions: `How well does the animation perform the prompt ${JSON.stringify(prompt)}: the right action, the right hand or body part, every part of the request?`, levels: levels('a different action', 'recognisable but incomplete or with the wrong hand / part', 'clearly and completely performs the request') },
    { type: 'predicate', name: 'mocap', instructions: 'This animation is motion capture of a real person (not keyframed, procedural or edited).' },
    { type: 'predicate', name: 'matches', instructions: `The character clearly performs ${JSON.stringify(prompt)} (right action, right hand / body part, all of it).` },
  ];
}

export const VIDEO_ABS_SCORES = ['natural', 'weight', 'overlap', 'ease', 'timing', 'foot_contact', 'alive', 'prompt'] as const;

export interface VideoAbsoluteResult {
  /** 0..1 per score question (expected level, normalised), predicates as probabilities. */
  scores: Record<string, number>;
  /** Mean of the motion questions (natural counted twice) + mocap predicate: the motion-quality summary 0..1. */
  motion: number;
  /** Mean of the prompt score and the matches predicate: 0..1. */
  intent: number;
  costUsd: number;
  latencyMs: number;
  model: string;
}

function expected(a: DecisionAnswer | undefined): number | undefined {
  if (!a) return undefined;
  if (a.type === 'predicate') return a.probability;
  if (a.type === 'score') {
    if (a.probabilities?.length) {
      const tot = a.probabilities.reduce((s, p) => s + p.probability, 0);
      if (tot > 0) return a.probabilities.reduce((s, p) => s + ((Number(p.label) - 1) / 4) * p.probability, 0) / tot;
    }
    return Number.isFinite(a.score) ? a.score : undefined;
  }
  return undefined;
}

/** Map Decisions answers to the result. Pure; exported for tests. */
export function mapVideoAbsolute(byName: Record<string, DecisionAnswer>): Pick<VideoAbsoluteResult, 'scores' | 'motion' | 'intent'> {
  const scores: Record<string, number> = {};
  for (const n of [...VIDEO_ABS_SCORES, 'mocap', 'matches']) { const v = expected(byName[n]); if (v !== undefined && Number.isFinite(v)) scores[n] = v; }
  const motionParts = ['natural', 'natural', 'weight', 'overlap', 'ease', 'timing', 'foot_contact', 'alive', 'mocap'].map((k) => scores[k]).filter((x): x is number => x !== undefined);
  const intentParts = ['prompt', 'matches'].map((k) => scores[k]).filter((x): x is number => x !== undefined);
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
  return { scores, motion: mean(motionParts), intent: mean(intentParts) };
}

export interface VideoAbsoluteOptions { call?: CallOptions; callFn?: typeof callDecisions }

export async function videoAbsolute(prompt: string, board: Buffer, opts: VideoAbsoluteOptions = {}): Promise<VideoAbsoluteResult> {
  const r = await (opts.callFn ?? callDecisions)({
    input: [
      { role: 'developer', content: VIDEO_ABS_SYSTEM },
      { role: 'user', content: [`Prompt: ${JSON.stringify(prompt)}.`, 'The image is the evidence board of one animation.', BOARD_NOTE].join('\n') },
    ],
    questions: videoAbsoluteQuestions(prompt),
    images: [{ data: board }],
  }, { timeoutMs: 60_000, maxRetries: 4, ...opts.call });
  return { ...mapVideoAbsolute(r.byName), costUsd: r.costUsd, latencyMs: r.latencyMs, model: r.model };
}
