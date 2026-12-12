// Tier 2: cheap visual predicates over the 3x3 contact sheet via the OpenAI Decisions API.
// Verified live (2026-12-12): `input` as a message array with input_text + input_image
// (base64 data URL) parts is accepted by gpt-6-luna; answers come back as
// {type:"predicate", name, probability}.
import type { MotionEvent, Scene, Tier2Result } from '../types.js';
import { type FetchLike, JudgeApiError, pngDataUrl, postJson, requireEnv } from './http.js';
import { estimateCost } from './pricing.js';
import { sceneEventSummary } from './summary.js';

export const DECISIONS_URL = 'https://api.openai.com/v1/decisions';

export type Polarity = 'good' | 'bad';

export interface PredicateSpec { name: string; polarity: Polarity; instructions: (scene: Scene, event: MotionEvent) => string }

export const TIER2_PREDICATES: PredicateSpec[] = [
  {
    name: 'element_clipped',
    polarity: 'bad',
    instructions: () => 'In at least one frame, a UI element (button, card, toast, text) is cut off by the edge of its tile, i.e. partly outside the viewport.',
  },
  {
    name: 'text_unreadable_mid_motion',
    polarity: 'bad',
    instructions: () => 'In at least one mid-animation frame, some text is hard to read because a moving element covers it, it is heavily scaled, or it overlaps other content.',
  },
  {
    name: 'feels_cluttered',
    polarity: 'bad',
    instructions: () => 'Across the frames, the motion makes the screen feel cluttered or chaotic: several things move at once, or elements pile on top of each other.',
  },
  {
    name: 'matches_tone',
    polarity: 'good',
    instructions: (scene) => `The motion fits a ${scene.tone} brand tone (e.g. professional = restrained and precise; playful = bouncy; calm = slow and gentle; energetic = quick and bold).`,
  },
  {
    name: 'motion_supports_intent',
    polarity: 'good',
    instructions: (_scene, event) =>
      `The motion draws attention to the right element and communicates the event: a "${event.kind}" event on ${event.targetIds.join(', ')}${event.note ? ` (intent: "${event.note}")` : ''}.`,
  },
];

export const POLARITY: Record<string, Polarity> = Object.fromEntries(TIER2_PREDICATES.map((p) => [p.name, p.polarity]));

export interface Tier2Options {
  model?: string;
  apiKey?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  predicates?: PredicateSpec[];
}

export interface Tier2Run {
  results: Tier2Result[];
  model: string;
  latencyMs: number;
  inputTokens?: number;
  /** Estimate from pricing.ts constants. */
  costUsd?: number;
  refusals: string[];
}

interface DecisionsResponse {
  model?: string;
  answers?: Array<{ type: string; name?: string; probability?: number; reason?: string }>;
  usage?: { input_tokens?: number };
}

export const SHEET_NOTE = 'Frames are a 3x3 contact sheet in reading order (left-to-right, top-to-bottom), timestamps in each tile ("t=…ms"). Each tile shows the full viewport.';

export function buildTier2Request(scene: Scene, event: MotionEvent, sheetPng: Buffer, model: string, predicates = TIER2_PREDICATES) {
  return {
    model,
    input: [
      {
        role: 'user',
        content: [
          { type: 'input_text', text: `${sceneEventSummary(scene, event)}\n${SHEET_NOTE}` },
          { type: 'input_image', image_url: pngDataUrl(sheetPng) },
        ],
      },
    ],
    questions: predicates.map((p) => ({ type: 'predicate', name: p.name, instructions: p.instructions(scene, event) })),
  };
}

export async function runTier2(scene: Scene, event: MotionEvent, sheetPng: Buffer, opts: Tier2Options = {}): Promise<Tier2Run> {
  const model = opts.model ?? process.env.DECISIONS_MODEL ?? 'gpt-6-luna';
  const apiKey = opts.apiKey ?? requireEnv('OPENAI_API_KEY');
  const body = buildTier2Request(scene, event, sheetPng, model, opts.predicates);
  const { json, latencyMs } = await postJson<DecisionsResponse>(DECISIONS_URL, body, { Authorization: `Bearer ${apiKey}` }, opts);
  if (!Array.isArray(json.answers)) throw new JudgeApiError(`Decisions response has no answers: ${JSON.stringify(json).slice(0, 300)}`);
  const results: Tier2Result[] = [];
  const refusals: string[] = [];
  for (const a of json.answers) {
    if (a.type === 'predicate' && a.name && typeof a.probability === 'number') results.push({ name: a.name, probability: a.probability, latencyMs });
    else refusals.push(a.name ?? a.type);
  }
  const inputTokens = json.usage?.input_tokens;
  return { results, model: json.model ?? model, latencyMs, inputTokens, costUsd: inputTokens !== undefined ? estimateCost(model, inputTokens, 0) : undefined, refusals };
}

/** Mean "goodness" of predicates in 0..1: good predicates count as p, bad ones as 1-p. Unknown names are ignored. */
export function tier2Goodness(results: Tier2Result[]): number | undefined {
  const vals = results.filter((r) => POLARITY[r.name]).map((r) => (POLARITY[r.name] === 'good' ? r.probability : 1 - r.probability));
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : undefined;
}
