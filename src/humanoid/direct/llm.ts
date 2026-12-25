// System 2 director: one Responses API call with strict JSON-schema output whose enums are the same option sets the
// Decisions API sees. Used as the LLM-only baseline (decide) and for router escalation of selected beats (decideBeats).
import type { OptionProb } from '../../types.js';
import type { Beat, BeatDecision, BeatEasing, BeatPlan, BodyPart, Hold, RootMove, SequenceDecision, Tempo } from '../types.js';
import { BODY_PARTS } from '../types.js';
import type { BeatEscalator, BeatsDecision, HumanoidDirector } from './director.js';
import { minConfidence } from './decisions.js';
import { BEAT_SLOTS, buildOptionSets, defaultPose, questionName, SLOT_DEFAULTS, type OptionSets, type PoseOption } from './options.js';
import { buildSequenceState, formatPicks, HUMANOID_PREAMBLE } from './questions.js';
import { callResponsesJson, type ResponsesOptions } from './responses.js';
import { HANDS, resolveMask, type Hand } from './mask.js';
import { applyScript } from './script-decide.js';
import { applyLocomotionValues, STEPS_OPTIONS, TURN_OPTIONS } from './locomotion.js';

export type HumanoidLlmOptions = ResponsesOptions & {
  /** Ask for the body-part mask (moves per part + hand). Default true. */
  mask?: boolean;
};

export const LLM_DIRECTOR_PROMPT =
  HUMANOID_PREAMBLE +
  ' Only use the allowed option names. For each beat also give your confidence (0..1) in its picks. Respond only with the JSON object.';

export const LLM_MASK_NOTE =
  "For each beat also say which body parts must visibly change pose to perform it (moves: false if the part can stay as it was; " +
  'false parts hold their previous pose, so their pose pick is ignored) and which hand(s) perform a manual gesture ' +
  '(hand: none|right|left|both; a one-handed gesture uses one hand unless both are asked for).';

/**
 * Output key of a beat. The request numbers beats from 1 ("1. jerks back", "Decide beats: 2, 3"), so the keys do too:
 * with 0-based keys (beat_1 = the second beat) gpt-5.5 often answered beat_1 for the FIRST beat when escalating beats
 * 2-3, shifting every escalated beat back by one ("run away" got the turn's picks and no steps; docs/gen-bench.md
 * "Motion coverage"). HUMANOID_ESC_KEYS=0 restores the 0-based keys (read at call time).
 */
export const escKeysOneBased = (): boolean => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_ESC_KEYS !== '0';
export function beatKey(index: number): string {
  return `beat_${escKeysOneBased() ? index + 1 : index}`;
}

export function optionsText(sets: OptionSets): string {
  return [
    ...BEAT_SLOTS.map((slot) => `${slot}: ${sets[slot].map((o) => `${o.value} (${o.description ?? ''})`).join('; ')}`),
    `steps (number of walking steps when root is a step move; else 1): ${STEPS_OPTIONS.map((o) => `${o.value} (${o.description})`).join('; ')}`,
    `turn_deg (turn angle when root is a turn; else 90): ${TURN_OPTIONS.map((o) => `${o.value} (${o.description})`).join('; ')}`,
  ].join('\n');
}

export function buildLlmDirectorRequest(plan: BeatPlan, sets: OptionSets, beatIndices: number[], context: BeatDecision[] = [], mask = true) {
  const beatProps: Record<string, unknown> = {};
  for (const slot of BEAT_SLOTS) beatProps[slot] = { type: 'string', enum: sets[slot].map((o) => o.value) };
  beatProps.steps = { type: 'string', enum: STEPS_OPTIONS.map((o) => o.value), description: 'Walking steps for a step_* root move (1 otherwise).' };
  beatProps.turn_deg = { type: 'string', enum: TURN_OPTIONS.map((o) => o.value), description: 'Turn angle (degrees) for a turn_* root move (90 otherwise).' };
  beatProps.confidence = { type: 'number', description: 'Your confidence 0..1 in the picks for this beat.' };
  if (mask) {
    beatProps.moves = {
      type: 'object',
      additionalProperties: false,
      description: 'true = the part must visibly change pose to perform this beat; false = it can stay as it was.',
      properties: Object.fromEntries(BODY_PARTS.map((p) => [p, { type: 'boolean' }])),
      required: [...BODY_PARTS],
    };
    beatProps.hand = { type: 'string', enum: [...HANDS], description: 'Which hand(s) perform the manual gesture.' };
  }
  const beatSchema = { type: 'object', additionalProperties: false, properties: beatProps, required: [...BEAT_SLOTS, 'steps', 'turn_deg', 'confidence', ...(mask ? ['moves', 'hand'] : [])] };
  const properties: Record<string, unknown> = {};
  // The schema and the option list are static (no prompt text) and come first, so the API's prompt cache can reuse
  // them across requests (gpt-5.5 cached 0 tokens when the beat phrases sat in the schema and the plan came first; the
  // phrases are in the sequence state below, numbered the same way).
  for (const i of beatIndices) properties[beatKey(i)] = { ...beatSchema, description: `Beat ${i + 1} (see the beat list).` };
  const lines = ['Allowed options:', optionsText(sets), '', buildSequenceState(plan)];
  const others = context.filter((d) => !beatIndices.includes(d.beatIndex));
  if (others.length) {
    lines.push('', 'Already decided (keep continuity with these):');
    for (const d of others) lines.push(`- beat ${d.beatIndex + 1}: ${formatPicks(d)}`);
  }
  lines.push('', `Decide beats: ${beatIndices.map((i) => i + 1).join(', ')}.`);
  return {
    developer: mask ? `${LLM_DIRECTOR_PROMPT} ${LLM_MASK_NOTE}` : LLM_DIRECTOR_PROMPT,
    user: lines.join('\n'),
    schemaName: 'humanoid_beats',
    schema: { type: 'object', additionalProperties: false, properties, required: beatIndices.map(beatKey) },
  };
}

const clamp01 = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : d);

/** Map one beat object from the LLM output; invalid values fall back to defaults. Pure; exported for tests. */
export function mapLlmBeat(beat: Beat, out: Record<string, unknown> | undefined, sets: OptionSets): BeatDecision {
  const o = out ?? {};
  const probabilities: Record<string, OptionProb[]> = {};
  const pick = (slot: (typeof BEAT_SLOTS)[number], dflt: string) => {
    const v = String(o[slot] ?? '');
    const value = sets[slot].some((x) => x.value === v) ? v : dflt;
    probabilities[questionName(beat.index, slot)] = [{ value, probability: 1 }];
    return value;
  };
  const poses = {} as Record<BodyPart, string>;
  for (const p of BODY_PARTS) poses[p] = pick(p, defaultPose(sets, p));
  const d: BeatDecision = {
    beatIndex: beat.index,
    poses,
    root: pick('root', SLOT_DEFAULTS.root) as RootMove,
    tempo: pick('tempo', SLOT_DEFAULTS.tempo) as Tempo,
    easing: pick('easing', SLOT_DEFAULTS.easing) as BeatEasing,
    hold: pick('hold', SLOT_DEFAULTS.hold) as Hold,
    confidence: out ? clamp01(o.confidence, 1) : 0,
    probabilities,
  };
  Object.assign(d, applyLocomotionValues(d.root, o.steps, o.turn_deg));
  // Body-part mask: same System 0 consistency rules as the Decisions path, with booleans as probabilities 1/0.
  const moves = o.moves && typeof o.moves === 'object' ? (o.moves as Record<string, unknown>) : undefined;
  if (moves || typeof o.hand === 'string') {
    const pMoves: Partial<Record<BodyPart, number>> = {};
    for (const p of BODY_PARTS) if (typeof moves?.[p] === 'boolean') pMoves[p] = moves[p] ? 1 : 0;
    const hand = (HANDS as readonly string[]).includes(String(o.hand)) ? (o.hand as Hand) : undefined;
    const m = resolveMask(`${beat.phrase} ${beat.emotion ?? ''}`, d.root, { pMoves, hand });
    d.active = m.active;
    d.hand = m.hand;
  }
  return d;
}

export class HumanoidLlmProvider implements HumanoidDirector, BeatEscalator {
  name = 'llm';
  constructor(readonly opts: HumanoidLlmOptions = {}) {}

  async decideBeats(plan: BeatPlan, poses: PoseOption[], beatIndices: number[], context: BeatDecision[] = []): Promise<BeatsDecision> {
    const sets = buildOptionSets(poses);
    const req = buildLlmDirectorRequest(plan, sets, beatIndices, context, this.opts.mask ?? true);
    const r = await callResponsesJson<Record<string, Record<string, unknown>>>(req, this.opts, 'LLM_MODEL');
    const beats = beatIndices.map((i) => {
      const beat = plan.beats.find((b) => b.index === i) ?? { index: i, phrase: '' };
      return mapLlmBeat(beat, r.parsed[beatKey(i)], sets);
    });
    return {
      beats,
      latencyMs: r.latencyMs,
      costUsd: r.costUsd,
      inputTokens: r.inputTokens,
      raw: { model: r.model, usage: r.usage, output: r.parsed, user: req.user },
    };
  }

  async decide(plan: BeatPlan, poses: PoseOption[]): Promise<SequenceDecision> {
    const r = await this.decideBeats(plan, poses, plan.beats.map((b) => b.index));
    return {
      prompt: plan.prompt,
      plan,
      beats: applyScript(plan, r.beats),
      source: 'llm_escalation',
      confidence: minConfidence(r.beats),
      latencyMs: r.latencyMs,
      costUsd: r.costUsd,
      inputTokens: r.inputTokens,
      raw: r.raw,
    };
  }
}
