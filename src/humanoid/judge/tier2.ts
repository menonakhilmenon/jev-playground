// Tier 2 for humanoid clips: cheap visual predicates over a 3x3 contact sheet via the OpenAI Decisions API.
// Reuses the UI judge's HTTP helper, Decisions URL and pricing. Each tile is labeled `t=…ms · beat i`.
import type { Tier2Result } from '../../types.js';
import { type FetchLike, JudgeApiError, pngDataUrl, postJson, requireEnv } from '../../judge/http.js';
import { estimateCost } from '../../judge/pricing.js';
import { DECISIONS_URL, type Polarity } from '../../judge/tier2.js';
import type { Beat } from '../types.js';

export const HUMANOID_SHEET_NOTE =
  'The image is a 3x3 contact sheet of one character animation, in reading order (left-to-right, top-to-bottom). Each tile is labeled "t=…ms · beat i": the time and which beat of the plan that frame belongs to.';

export interface HumanoidPredicateContext { prompt: string; beats: Beat[]; sheetNote?: string }

export interface HumanoidPredicate { name: string; polarity: Polarity; instructions: (ctx: HumanoidPredicateContext) => string }

export const HUMANOID_PREDICATES: HumanoidPredicate[] = [
  {
    name: 'pose_unnatural',
    polarity: 'bad',
    instructions: () => 'In at least one frame the body is in a pose a real person could not or would not hold: joints bent the wrong way, a twisted or broken-looking spine, limbs at impossible angles.',
  },
  {
    name: 'limb_through_body',
    polarity: 'bad',
    // Live probe: the looser wording ("passes through the torso ... or sinks below the floor") fired at 0.87 on a clean
    // stick sheet; this wording is ~0.2 on clean sheets. Neither detects real penetration reliably: Tier 1 owns that.
    instructions: () => 'In at least one frame a hand or forearm is clearly buried inside the chest, belly or head (its end point sits inside the body outline). Ignore arms that merely cross in front of or behind the body in this view.',
  },
  {
    name: 'off_balance',
    polarity: 'bad',
    instructions: () => 'In at least one frame the character would fall over: the body leans far past its feet with nothing supporting it, or it floats above the floor while it should be standing.',
  },
  {
    name: 'matches_prompt',
    polarity: 'good',
    instructions: (ctx) => `Across the frames the character clearly performs the requested action, in order: "${ctx.prompt}".`,
  },
];

export const beatPredicateName = (i: number) => `beat_${i}_shows`;

export function beatPredicates(beats: Beat[]): HumanoidPredicate[] {
  return beats.map((b) => ({
    name: beatPredicateName(b.index),
    polarity: 'good' as const,
    instructions: () => `Some frame labeled beat ${b.index} shows the character: '${b.phrase}'${b.emotion ? ` (mood: ${b.emotion})` : ''}.`,
  }));
}

export function humanoidPolarity(name: string): Polarity | undefined {
  if (/^beat_\d+_shows$/.test(name)) return 'good';
  return HUMANOID_PREDICATES.find((p) => p.name === name)?.polarity;
}

export interface HumanoidTier2Options {
  model?: string;
  apiKey?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  /** Override the fixed predicates (beat predicates are always added unless includeBeats=false). */
  predicates?: HumanoidPredicate[];
  includeBeats?: boolean;
}

export interface HumanoidTier2Run {
  results: Tier2Result[];
  /** Mean goodness 0..1 over all predicates (bad ones inverted). */
  goodness?: number;
  /** Mean goodness of the fixed (non-beat) predicates only. */
  globalGoodness?: number;
  /** P(beat_i_shows) per beat, aligned with the beats passed in (undefined if missing/refused). */
  perBeat: Array<number | undefined>;
  model: string;
  latencyMs: number;
  inputTokens?: number;
  /** Estimate from src/judge/pricing.ts constants. */
  costUsd?: number;
  refusals: string[];
}

interface DecisionsResponse {
  model?: string;
  answers?: Array<{ type: string; name?: string; probability?: number }>;
  usage?: { input_tokens?: number };
}

export function buildHumanoidTier2Request(ctx: HumanoidPredicateContext, sheetPng: Buffer, model: string, opts: Pick<HumanoidTier2Options, 'predicates' | 'includeBeats'> = {}) {
  const preds = [...(opts.predicates ?? HUMANOID_PREDICATES), ...(opts.includeBeats === false ? [] : beatPredicates(ctx.beats))];
  const beatList = ctx.beats.map((b) => `beat ${b.index}: ${b.phrase}`).join('\n');
  return {
    model,
    input: [
      {
        role: 'user',
        content: [
          { type: 'input_text', text: [`Prompt: "${ctx.prompt}"`, `Planned beats:\n${beatList}`, HUMANOID_SHEET_NOTE, ctx.sheetNote ?? ''].filter(Boolean).join('\n') },
          { type: 'input_image', image_url: pngDataUrl(sheetPng) },
        ],
      },
    ],
    questions: preds.map((p) => ({ type: 'predicate', name: p.name, instructions: p.instructions(ctx) })),
  };
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);

/** Mean goodness of humanoid predicates in 0..1 (bad predicates inverted; unknown names ignored). */
export function humanoidTier2Goodness(results: Tier2Result[], filter: (name: string) => boolean = () => true): number | undefined {
  return mean(
    results
      .filter((r) => filter(r.name) && humanoidPolarity(r.name))
      .map((r) => (humanoidPolarity(r.name) === 'good' ? r.probability : 1 - r.probability)),
  );
}

export async function runHumanoidTier2(ctx: HumanoidPredicateContext, sheetPng: Buffer, opts: HumanoidTier2Options = {}): Promise<HumanoidTier2Run> {
  const model = opts.model ?? process.env.DECISIONS_MODEL ?? 'gpt-6-luna';
  const apiKey = opts.apiKey ?? requireEnv('OPENAI_API_KEY');
  const body = buildHumanoidTier2Request(ctx, sheetPng, model, opts);
  const { json, latencyMs } = await postJson<DecisionsResponse>(DECISIONS_URL, body, { Authorization: `Bearer ${apiKey}` }, opts);
  if (!Array.isArray(json.answers)) throw new JudgeApiError(`Decisions response has no answers: ${JSON.stringify(json).slice(0, 300)}`);
  const results: Tier2Result[] = [];
  const refusals: string[] = [];
  for (const a of json.answers) {
    if (a.type === 'predicate' && a.name && typeof a.probability === 'number') results.push({ name: a.name, probability: a.probability, latencyMs });
    else refusals.push(a.name ?? a.type);
  }
  const inputTokens = json.usage?.input_tokens;
  return {
    results,
    goodness: humanoidTier2Goodness(results),
    globalGoodness: humanoidTier2Goodness(results, (n) => !n.startsWith('beat_')),
    perBeat: ctx.beats.map((b) => results.find((r) => r.name === beatPredicateName(b.index))?.probability),
    model: json.model ?? model,
    latencyMs,
    inputTokens,
    costUsd: inputTokens !== undefined ? estimateCost(model, inputTokens, 0) : undefined,
    refusals,
  };
}
