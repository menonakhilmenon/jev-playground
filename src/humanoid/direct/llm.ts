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

export type HumanoidLlmOptions = ResponsesOptions;

export const LLM_DIRECTOR_PROMPT =
  HUMANOID_PREAMBLE +
  ' Only use the allowed option names. For each beat also give your confidence (0..1) in its picks. Respond only with the JSON object.';

export function beatKey(index: number): string {
  return `beat_${index}`;
}

export function optionsText(sets: OptionSets): string {
  return BEAT_SLOTS.map((slot) => `${slot}: ${sets[slot].map((o) => `${o.value} (${o.description ?? ''})`).join('; ')}`).join('\n');
}

export function buildLlmDirectorRequest(plan: BeatPlan, sets: OptionSets, beatIndices: number[], context: BeatDecision[] = []) {
  const beatProps: Record<string, unknown> = {};
  for (const slot of BEAT_SLOTS) beatProps[slot] = { type: 'string', enum: sets[slot].map((o) => o.value) };
  beatProps.confidence = { type: 'number', description: 'Your confidence 0..1 in the picks for this beat.' };
  const beatSchema = { type: 'object', additionalProperties: false, properties: beatProps, required: [...BEAT_SLOTS, 'confidence'] };
  const properties: Record<string, unknown> = {};
  for (const i of beatIndices) {
    const b = plan.beats.find((x) => x.index === i);
    properties[beatKey(i)] = { ...beatSchema, description: `Beat ${i + 1}: ${b?.phrase ?? ''}` };
  }
  const lines = [buildSequenceState(plan), '', 'Allowed options:', optionsText(sets)];
  const others = context.filter((d) => !beatIndices.includes(d.beatIndex));
  if (others.length) {
    lines.push('', 'Already decided (keep continuity with these):');
    for (const d of others) lines.push(`- beat ${d.beatIndex + 1}: ${formatPicks(d)}`);
  }
  lines.push('', `Decide beats: ${beatIndices.map((i) => i + 1).join(', ')}.`);
  return {
    developer: LLM_DIRECTOR_PROMPT,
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
  return {
    beatIndex: beat.index,
    poses,
    root: pick('root', SLOT_DEFAULTS.root) as RootMove,
    tempo: pick('tempo', SLOT_DEFAULTS.tempo) as Tempo,
    easing: pick('easing', SLOT_DEFAULTS.easing) as BeatEasing,
    hold: pick('hold', SLOT_DEFAULTS.hold) as Hold,
    confidence: out ? clamp01(o.confidence, 1) : 0,
    probabilities,
  };
}

export class HumanoidLlmProvider implements HumanoidDirector, BeatEscalator {
  name = 'llm';
  constructor(readonly opts: HumanoidLlmOptions = {}) {}

  async decideBeats(plan: BeatPlan, poses: PoseOption[], beatIndices: number[], context: BeatDecision[] = []): Promise<BeatsDecision> {
    const sets = buildOptionSets(poses);
    const req = buildLlmDirectorRequest(plan, sets, beatIndices, context);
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
      beats: r.beats,
      source: 'llm_escalation',
      confidence: minConfidence(r.beats),
      latencyMs: r.latencyMs,
      costUsd: r.costUsd,
      inputTokens: r.inputTokens,
      raw: r.raw,
    };
  }
}
