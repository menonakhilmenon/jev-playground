// Tier 3: VLM rubric judge (taste only — timing/correctness belong to Tier 1).
// Default provider: OpenAI Responses API, model env JUDGE_MODEL (default gpt-5.5, vision verified live).
// Alternate provider: Anthropic Messages API (claude-sonnet-5-5) — implemented per docs, NOT tested live.
import type { AnimationPlan, MotionEvent, Scene, Tier3Result, Trace } from '../types.js';
import { type FetchLike, JudgeApiError, pngDataUrl, postJson, requireEnv } from './http.js';
import { estimateCost, type Price } from './pricing.js';
import { compactPlan, sceneEventSummary, traceSummary } from './summary.js';
import { SHEET_NOTE } from './tier2.js';

export const RUBRIC = {
  easing_naturalness: {
    1: 'Mechanical or broken: linear or jerky movement, abrupt starts/stops, visible jumps between frames.',
    3: 'Acceptable: mostly smooth, but one element accelerates or settles unnaturally.',
    5: 'Natural: every element eases in/out like a physical object; settles cleanly with at most a small overshoot.',
  },
  focal_clarity: {
    1: 'No clear focus: several elements compete, or the motion pulls the eye away from what matters.',
    3: 'Focus is mostly clear but a secondary element moves enough to distract.',
    5: 'Exactly one focal point at a time; the eye is led straight to the element that matters.',
  },
  tone_match: {
    1: 'Contradicts the brand tone (e.g. bouncy/chaotic for professional, sluggish for energetic).',
    3: 'Neutral: does not clash with the tone but does not express it either.',
    5: 'Clearly expresses the tone in its character (restraint, bounce, calm, energy).',
  },
  intent_match: {
    1: 'Motion miscommunicates the event (e.g. success feels like an error, or nothing signals the change).',
    3: 'Communicates the event but weakly or on the wrong element.',
    5: 'Motion unmistakably communicates the event and its intent on the right element.',
  },
  polish: {
    1: 'Looks broken: clipping, overlapping text, elements off-screen or not settling.',
    3: 'Works but has a visible rough edge (minor overlap, awkward timing, crowding).',
    5: 'Production quality: clean, intentional, nothing to fix.',
  },
} as const;

export type RubricKey = keyof typeof RUBRIC;
export const RUBRIC_KEYS = Object.keys(RUBRIC) as RubricKey[];

export interface CritiqueBullet { elementId: string; tStartMs: number; tEndMs: number; property: string; issue: string }

export interface Tier3Detail extends Tier3Result {
  provider: Provider;
  bullets: CritiqueBullet[];
  inputTokens?: number;
  outputTokens?: number;
  /** costUsd is an ESTIMATE from pricing.ts constants. */
  costIsEstimate: true;
}

export type Provider = 'openai' | 'anthropic';

export interface Tier3Options {
  provider?: Provider;
  model?: string;
  apiKey?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  /** OpenAI reasoning effort; low keeps latency down. */
  reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high';
  maxOutputTokens?: number;
  price?: Partial<Price>;
}

export interface JudgeInput { scene: Scene; event: MotionEvent; plan: AnimationPlan; trace: Trace; sheetPng?: Buffer }

// ---------------- provider plumbing ----------------

export interface VisionCall { system: string; text: string; images: Buffer[]; schemaName: string; schema: Record<string, unknown> }
export interface VisionResult { json: unknown; model: string; latencyMs: number; inputTokens?: number; outputTokens?: number; cachedTokens?: number }

export function resolveProvider(opts: Tier3Options): { provider: Provider; model: string } {
  const provider = opts.provider ?? (process.env.JUDGE_PROVIDER as Provider | undefined) ?? 'openai';
  const model = opts.model ?? (provider === 'anthropic' ? process.env.ANTHROPIC_JUDGE_MODEL ?? 'claude-sonnet-5-5' : process.env.JUDGE_MODEL ?? 'gpt-5.5');
  return { provider, model };
}

async function callOpenAI(call: VisionCall, model: string, opts: Tier3Options): Promise<VisionResult> {
  const apiKey = opts.apiKey ?? requireEnv('OPENAI_API_KEY');
  const body = {
    model,
    instructions: call.system,
    input: [
      {
        role: 'user',
        content: [{ type: 'input_text', text: call.text }, ...call.images.map((png) => ({ type: 'input_image', image_url: pngDataUrl(png) }))],
      },
    ],
    reasoning: { effort: opts.reasoningEffort ?? 'low' },
    store: false,
    max_output_tokens: opts.maxOutputTokens ?? 4000,
    text: { format: { type: 'json_schema', name: call.schemaName, strict: true, schema: call.schema } },
  };
  const { json, latencyMs } = await postJson<any>('https://api.openai.com/v1/responses', body, { Authorization: `Bearer ${apiKey}` }, { timeoutMs: opts.timeoutMs ?? 120_000, fetchImpl: opts.fetchImpl });
  if (json.status && json.status !== 'completed') throw new JudgeApiError(`Responses status ${json.status}: ${JSON.stringify(json.incomplete_details ?? json.error)}`);
  const parts = (json.output ?? []).flatMap((o: any) => (o.type === 'message' ? o.content ?? [] : []));
  const refusal = parts.find((p: any) => p.type === 'refusal');
  if (refusal) throw new JudgeApiError(`Judge refused: ${refusal.refusal}`);
  const text = parts.filter((p: any) => p.type === 'output_text').map((p: any) => p.text).join('');
  if (!text) throw new JudgeApiError('Responses output had no output_text');
  return { json: JSON.parse(text), model: json.model ?? model, latencyMs, inputTokens: json.usage?.input_tokens, outputTokens: json.usage?.output_tokens, cachedTokens: json.usage?.input_tokens_details?.cached_tokens };
}

/** Anthropic Messages API; structured output via a forced tool call. Not live-tested (no key). */
async function callAnthropic(call: VisionCall, model: string, opts: Tier3Options): Promise<VisionResult> {
  const apiKey = opts.apiKey ?? requireEnv('ANTHROPIC_API_KEY');
  const body = {
    model,
    max_tokens: opts.maxOutputTokens ?? 2000,
    system: call.system,
    tools: [{ name: call.schemaName, description: 'Record the judgement.', input_schema: call.schema }],
    tool_choice: { type: 'tool', name: call.schemaName },
    messages: [
      {
        role: 'user',
        content: [
          ...call.images.map((png) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } })),
          { type: 'text', text: call.text },
        ],
      },
    ],
  };
  const { json, latencyMs } = await postJson<any>(
    'https://api.anthropic.com/v1/messages',
    body,
    { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    { timeoutMs: opts.timeoutMs ?? 120_000, fetchImpl: opts.fetchImpl },
  );
  const tool = (json.content ?? []).find((c: any) => c.type === 'tool_use');
  if (!tool) throw new JudgeApiError(`Anthropic response had no tool_use (stop_reason ${json.stop_reason})`);
  return { json: tool.input, model: json.model ?? model, latencyMs, inputTokens: json.usage?.input_tokens, outputTokens: json.usage?.output_tokens };
}

export function callVision(call: VisionCall, opts: Tier3Options): Promise<VisionResult> {
  const { provider, model } = resolveProvider(opts);
  return provider === 'anthropic' ? callAnthropic(call, model, opts) : callOpenAI(call, model, opts);
}

// ---------------- rubric judge ----------------

const score = { type: 'integer', enum: [1, 2, 3, 4, 5] };

export const RUBRIC_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    scores: {
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries(RUBRIC_KEYS.map((k) => [k, score])),
      required: RUBRIC_KEYS,
    },
    critique: {
      type: 'array',
      description: 'At most 3 most important issues; empty if nothing to fix.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          elementId: { type: 'string' },
          tStartMs: { type: 'number' },
          tEndMs: { type: 'number' },
          property: { type: 'string', description: 'e.g. translateY, scale, opacity, easing, timing' },
          issue: { type: 'string' },
        },
        required: ['elementId', 'tStartMs', 'tEndMs', 'property', 'issue'],
      },
    },
  },
  required: ['scores', 'critique'],
};

function rubricText(): string {
  return RUBRIC_KEYS.map((k) => `${k}:\n` + Object.entries(RUBRIC[k]).map(([n, d]) => `  ${n} = ${d}`).join('\n') + '\n  (2 and 4 are in between)').join('\n');
}

export const JUDGE_SYSTEM = [
  'You are a senior motion designer reviewing a UI micro-animation.',
  'You judge look and feel only. Exact timing and correctness are verified separately by code, so use the numeric trace for precise values rather than guessing from frames.',
  'Score each rubric item 1-5 using the anchored descriptions. Be strict: 5 means nothing to improve.',
  'Critique: up to 3 bullets, most important first. Each MUST name an element id from the scene, a time range in ms, and the animated property.',
].join('\n');

export function buildJudgePrompt(input: JudgeInput): string {
  return [
    sceneEventSummary(input.scene, input.event),
    input.sheetPng ? SHEET_NOTE : 'No contact sheet available; judge from the plan and trace.',
    `Plan (keyframes are offsets from rest; offset 0..1 of each track):\n${compactPlan(input.plan)}`,
    `Trace (per element per sample: dx,dy px offset of center from rest, s=scale, o=opacity):\n${traceSummary(input.scene, input.trace)}`,
    `Rubric:\n${rubricText()}`,
  ].join('\n\n');
}

function clampScore(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(5, Math.max(1, n)) : 3;
}

export function formatCritique(bullets: CritiqueBullet[]): string {
  return bullets.map((b) => `- ${b.elementId} @ ${Math.round(b.tStartMs)}-${Math.round(b.tEndMs)}ms, ${b.property}: ${b.issue}`).join('\n');
}

export function parseRubric(raw: unknown, scene?: Scene): { scores: Record<RubricKey, number>; bullets: CritiqueBullet[] } {
  const obj = (raw ?? {}) as { scores?: Record<string, unknown>; critique?: unknown };
  if (!obj.scores) throw new JudgeApiError(`Judge output missing scores: ${JSON.stringify(raw).slice(0, 200)}`);
  const scores = Object.fromEntries(RUBRIC_KEYS.map((k) => [k, clampScore(obj.scores![k])])) as Record<RubricKey, number>;
  const ids = scene ? new Set(scene.elements.map((e) => e.id)) : undefined;
  const bullets = (Array.isArray(obj.critique) ? obj.critique : [])
    .filter((b: any) => b && typeof b.elementId === 'string' && typeof b.issue === 'string')
    .filter((b: any) => !ids || ids.has(b.elementId))
    .slice(0, 3)
    .map((b: any) => ({ elementId: b.elementId, tStartMs: Number(b.tStartMs) || 0, tEndMs: Number(b.tEndMs) || 0, property: String(b.property ?? ''), issue: b.issue }));
  return { scores, bullets };
}

export async function runTier3(input: JudgeInput, opts: Tier3Options = {}): Promise<Tier3Detail> {
  const { provider } = resolveProvider(opts);
  const res = await callVision(
    { system: JUDGE_SYSTEM, text: buildJudgePrompt(input), images: input.sheetPng ? [input.sheetPng] : [], schemaName: 'motion_rubric', schema: RUBRIC_SCHEMA },
    opts,
  );
  const { scores, bullets } = parseRubric(res.json, input.scene);
  return {
    scores,
    critique: formatCritique(bullets),
    bullets,
    model: res.model,
    provider,
    latencyMs: res.latencyMs,
    inputTokens: res.inputTokens,
    outputTokens: res.outputTokens,
    costUsd: estimateCost(res.model, res.inputTokens, res.outputTokens, opts.price),
    costIsEstimate: true,
  };
}

export function meanRubric(scores: Record<string, number>): number | undefined {
  const vals = RUBRIC_KEYS.map((k) => scores[k]).filter((v): v is number => typeof v === 'number');
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : undefined;
}

// ---------------- pairwise ----------------

export interface Candidate { plan: AnimationPlan; trace: Trace; sheetPng?: Buffer }

export interface PairResult {
  winner: 'A' | 'B' | 'tie';
  /** Raw verdicts: order[0] shows A first, order[1] shows B first. Values are in A/B terms. */
  orders: ['A' | 'B' | 'tie', 'A' | 'B' | 'tie'];
  reasons: [string, string];
  latencyMs: number;
  costUsd: number;
  model: string;
}

export const PAIR_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    reason: { type: 'string', description: 'One or two sentences naming element ids, time ranges and properties.' },
    better: { type: 'string', enum: ['1', '2', 'tie'] },
  },
  required: ['reason', 'better'],
};

async function judgeOrder(scene: Scene, event: MotionEvent, first: Candidate, second: Candidate, opts: Tier3Options) {
  const text = [
    sceneEventSummary(scene, event),
    'Two candidate animations for the same event. Decide which better serves the event and the tone (easing, single focal point, tone, intent, polish). Answer "tie" only if they are genuinely equivalent.',
    first.sheetPng && second.sheetPng ? `Image 1 is candidate 1, image 2 is candidate 2. ${SHEET_NOTE}` : '',
    `Candidate 1 plan: ${compactPlan(first.plan)}\nCandidate 1 trace:\n${traceSummary(scene, first.trace)}`,
    `Candidate 2 plan: ${compactPlan(second.plan)}\nCandidate 2 trace:\n${traceSummary(scene, second.trace)}`,
  ]
    .filter(Boolean)
    .join('\n\n');
  const images = first.sheetPng && second.sheetPng ? [first.sheetPng, second.sheetPng] : [];
  return callVision({ system: 'You are a senior motion designer comparing two UI micro-animations. Judge look and feel; use the numeric traces for timing.', text, images, schemaName: 'pairwise', schema: PAIR_SCHEMA }, opts);
}

/** Judges A vs B in both presentation orders; inconsistent verdicts become a tie. */
export async function comparePair(scene: Scene, event: MotionEvent, a: Candidate, b: Candidate, opts: Tier3Options = {}): Promise<PairResult> {
  const [ab, ba] = await Promise.all([judgeOrder(scene, event, a, b, opts), judgeOrder(scene, event, b, a, opts)]);
  const v1 = String((ab.json as any)?.better);
  const v2 = String((ba.json as any)?.better);
  const o1: 'A' | 'B' | 'tie' = v1 === '1' ? 'A' : v1 === '2' ? 'B' : 'tie';
  const o2: 'A' | 'B' | 'tie' = v2 === '1' ? 'B' : v2 === '2' ? 'A' : 'tie';
  const winner = o1 === o2 ? o1 : 'tie';
  const cost = (r: VisionResult) => estimateCost(r.model, r.inputTokens, r.outputTokens, opts.price);
  return {
    winner,
    orders: [o1, o2],
    reasons: [String((ab.json as any)?.reason ?? ''), String((ba.json as any)?.reason ?? '')],
    latencyMs: Math.max(ab.latencyMs, ba.latencyMs),
    costUsd: cost(ab) + cost(ba),
    model: ab.model,
  };
}
