// Tier 3 for humanoid clips: VLM rubric judge (prompt adherence + taste). Physical correctness is Tier 1's job;
// the judge gets a compact numeric summary so it does not have to guess heights/timing from pixels.
// Provider plumbing (OpenAI Responses default, Anthropic optional) is reused from src/judge/tier3.ts.
import type { Tier3Result } from '../../types.js';
import { JudgeApiError } from '../../judge/http.js';
import { estimateCost } from '../../judge/pricing.js';
import { callVision, PAIR_SCHEMA, type Provider, resolveProvider, type Tier3Options, type VisionResult } from '../../judge/tier3.js';
import { BODY_PARTS, type BodyPart, type HumanoidClip, type JointSample, type JointTrace, type SequenceDecision } from '../types.js';
import { beatRanges, type BeatRange, centerOfMass, forwardOf, normalizeTrace, r2 } from './beats.js';
import { HUMANOID_SHEET_NOTE } from './tier2.js';

export type { Tier3Options } from '../../judge/tier3.js';

export const HUMANOID_RUBRIC = {
  prompt_adherence: {
    1: 'Does a different action, or most planned beats are missing or unrecognizable.',
    3: 'The action is recognizable but one beat is weak, out of order, or uses the wrong limb/body part.',
    5: 'Every beat reads clearly, in the planned order, with the right body parts.',
  },
  naturalness: {
    1: 'Robotic or anatomically impossible poses (wrong-way joints, limbs through the body).',
    3: 'Plausible but stiff: idle parts frozen, or one awkward pose.',
    5: 'Poses a real person would make, with relaxed, supporting secondary parts (head, spine, free arm).',
  },
  weight_and_balance: {
    1: 'Floats above or sinks into the floor, or would clearly fall over.',
    3: 'Mostly grounded, but a weight shift is missing or a pose looks tippy.',
    5: 'Clearly grounded: weight sits over the feet (or seat) and shifts sell the action.',
  },
  timing_and_spacing: {
    1: 'Beats too fast to read, dead holds, or popping between poses.',
    3: 'Readable but uniform and mechanical; little anticipation or settle.',
    5: 'Clear rhythm: anticipation, follow-through and holds where they help reading.',
  },
  expressiveness: {
    1: 'Blank: no intent or emotion beyond the bare action.',
    3: 'Correct action but neutral; head/spine do not support it.',
    5: 'Clear intent and mood; head and spine support every beat.',
  },
} as const;

export type HumanoidRubricKey = keyof typeof HUMANOID_RUBRIC;
export const HUMANOID_RUBRIC_KEYS = Object.keys(HUMANOID_RUBRIC) as HumanoidRubricKey[];

export const CRITIQUE_PARTS = [...BODY_PARTS, 'root', 'timing'] as const;
export type CritiquePart = (typeof CRITIQUE_PARTS)[number];

export interface HumanoidCritique { beat: number; tStartMs: number; tEndMs: number; bodyPart: CritiquePart; issue: string; fix: string }
export interface BeatVerdict { beat: number; ok: boolean; issue?: string }

export interface HumanoidTier3Detail extends Tier3Result {
  provider: Provider;
  bullets: HumanoidCritique[];
  beats: BeatVerdict[];
  inputTokens?: number;
  outputTokens?: number;
  /** costUsd is an ESTIMATE from src/judge/pricing.ts constants. */
  costIsEstimate: true;
}

export interface HumanoidJudgeInput {
  clip: HumanoidClip;
  trace: JointTrace;
  decision?: SequenceDecision;
  sheetPng?: Buffer;
  /** Extra description of the sheet's rendering (e.g. STICK_SHEET_NOTE). */
  sheetNote?: string;
  /** Available pose names per part, so fixes can be phrased in pose-library terms. */
  poseLibrary?: Partial<Record<BodyPart, string[]>>;
}

// ---------------- prompt ----------------

const score = { type: 'integer', enum: [1, 2, 3, 4, 5] };

export const HUMANOID_RUBRIC_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    scores: {
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries(HUMANOID_RUBRIC_KEYS.map((k) => [k, score])),
      required: HUMANOID_RUBRIC_KEYS,
    },
    beats: {
      type: 'array',
      description: 'One verdict per planned beat: does that beat read as its phrase?',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: { beat: { type: 'integer' }, ok: { type: 'boolean' }, issue: { type: 'string', description: 'Empty when ok.' } },
        required: ['beat', 'ok', 'issue'],
      },
    },
    critique: {
      type: 'array',
      description: 'At most 3 most important issues, most important first; empty if nothing to fix.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          beat: { type: 'integer' },
          tStartMs: { type: 'number' },
          tEndMs: { type: 'number' },
          bodyPart: { type: 'string', enum: [...CRITIQUE_PARTS] },
          issue: { type: 'string' },
          fix: { type: 'string', description: 'Concrete fix in pose-library terms, e.g. "right_arm: use wave instead of raise_overhead" or "tempo: slow".' },
        },
        required: ['beat', 'tStartMs', 'tEndMs', 'bodyPart', 'issue', 'fix'],
      },
    },
  },
  required: ['scores', 'beats', 'critique'],
};

function rubricText(): string {
  return HUMANOID_RUBRIC_KEYS.map((k) => `${k}:\n` + Object.entries(HUMANOID_RUBRIC[k]).map(([n, d]) => `  ${n} = ${d}`).join('\n') + '\n  (2 and 4 are in between)').join('\n');
}

export const HUMANOID_JUDGE_SYSTEM = [
  'You are a senior character animator reviewing a short humanoid keyframe animation made from a text prompt.',
  'You judge prompt adherence and taste. Physical correctness (floor contact, penetration, bone lengths, exact timing) is verified separately by code: use the numeric summary for precise heights, offsets and times instead of guessing from the frames.',
  'Score each rubric item 1-5 using the anchored descriptions. Be strict: 5 means nothing to improve.',
  'Give one verdict per planned beat. Critique: up to 3 bullets, most important first. Each MUST name the beat index, a time range in ms inside that beat, one body part, the issue, and a concrete fix expressed as a pose/root/tempo choice from the library when possible.',
].join('\n');

function nearestSample(samples: JointSample[], t: number): JointSample | undefined {
  let best: JointSample | undefined;
  for (const s of samples) if (!best || Math.abs(s.t - t) < Math.abs(best.t - t)) best = s;
  return best;
}

/** Per beat, at its settled time: hips height, CoM offset from the feet midpoint (fwd/left), wrist heights, root, lowest joint. */
export function numericSummary(clip: HumanoidClip, trace: JointTrace, beats: BeatRange[]): string {
  const samples = normalizeTrace(trace, clip).samples;
  const lines = ['beat | t(ms) | hips_y | com_offset fwd/left (m, from feet midpoint) | wrist_y L/R | root x,z,yaw | lowest joint y'];
  for (const b of beats) {
    const s = nearestSample(samples, b.t1);
    if (!s) continue;
    const com = centerOfMass(s);
    const mid = [(s.world.l_ankle[0] + s.world.r_ankle[0]) / 2, (s.world.l_ankle[2] + s.world.r_ankle[2]) / 2];
    const f = forwardOf(s.root.yaw);
    const dx = com[0] - mid[0];
    const dz = com[2] - mid[1];
    const fwd = dx * f[0] + dz * f[2];
    const left = dx * f[2] - dz * f[0]; // +X is the character's left at yaw 0
    const low = Object.entries(s.world).reduce((a, [j, p]) => (p[1] < a[1] ? [j, p[1]] as [string, number] : a), ['', Infinity] as [string, number]);
    lines.push(
      `${b.index} | ${Math.round(b.t0)}-${Math.round(b.t1)} (sampled ${Math.round(s.t)}) | ${r2(s.world.hips[1])} | ${r2(fwd)}/${r2(left)} | ${r2(s.world.l_wrist[1])}/${r2(s.world.r_wrist[1])} | ${r2(s.root.x)},${r2(s.root.z)},${Math.round(s.root.yaw)} | ${low[0]} ${r2(low[1])}`,
    );
  }
  return lines.join('\n');
}

export function beatListText(beats: BeatRange[]): string {
  return beats
    .map((b) => {
      const d = b.decision;
      const poses = d ? ` | poses ${BODY_PARTS.map((p) => `${p}=${d.active?.[p] === false ? '(held)' : d.poses[p]}`).join(', ')}; root=${d.root}, tempo=${d.tempo}, easing=${d.easing}, hold=${d.hold}` : '';
      return `beat ${b.index} (${Math.round(b.t0)}-${Math.round(b.t1)}ms): "${b.phrase ?? '?'}"${poses}`;
    })
    .join('\n');
}

export function buildHumanoidJudgePrompt(input: HumanoidJudgeInput): string {
  const beats = beatRanges(input.clip, input.decision);
  const lib = input.poseLibrary
    ? `Pose library (name per body part):\n${Object.entries(input.poseLibrary).map(([p, names]) => `${p}: ${names?.join(', ')}`).join('\n')}\nRoot moves: stay, step_forward, step_back, step_left, step_right, turn_left, turn_right, hop. Tempos: snappy, normal, slow. Holds: none, short, long.`
    : '';
  // The static sections (rubric, pose library, sheet note) come first and the clip's own after them, so the API's
  // prompt cache can reuse the prefix across clips (gpt-5.5 cached 0 of ~4k input tokens with the prompt first).
  return [
    `Rubric:\n${rubricText()}`,
    lib,
    input.sheetPng ? [HUMANOID_SHEET_NOTE, input.sheetNote ?? ''].filter(Boolean).join(' ') : 'No contact sheet available; judge from the poses and numbers.',
    `Prompt: "${input.decision?.prompt ?? input.clip.prompt}" (clip ${input.clip.durationMs} ms)`,
    `Beats and chosen poses:\n${beatListText(beats)}`,
    `Numeric summary (meters, Y up, floor y=0; standing hips ~0.95, ankles ~0.08):\n${numericSummary(input.clip, input.trace, beats)}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

// ---------------- parsing ----------------

function clampScore(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(5, Math.max(1, n)) : 3;
}

export function parseHumanoidRubric(raw: unknown, beatIndices?: number[]): { scores: Record<HumanoidRubricKey, number>; bullets: HumanoidCritique[]; beats: BeatVerdict[] } {
  const obj = (raw ?? {}) as { scores?: Record<string, unknown>; critique?: unknown; beats?: unknown };
  if (!obj.scores) throw new JudgeApiError(`Judge output missing scores: ${JSON.stringify(raw).slice(0, 200)}`);
  const scores = Object.fromEntries(HUMANOID_RUBRIC_KEYS.map((k) => [k, clampScore(obj.scores![k])])) as Record<HumanoidRubricKey, number>;
  const known = beatIndices ? new Set(beatIndices) : undefined;
  const bullets = (Array.isArray(obj.critique) ? obj.critique : [])
    .filter((b: any) => b && Number.isInteger(b.beat) && typeof b.issue === 'string' && (CRITIQUE_PARTS as readonly string[]).includes(b.bodyPart))
    .filter((b: any) => !known || known.has(b.beat))
    .slice(0, 3)
    .map((b: any) => ({ beat: b.beat, tStartMs: Number(b.tStartMs) || 0, tEndMs: Number(b.tEndMs) || 0, bodyPart: b.bodyPart as CritiquePart, issue: b.issue, fix: String(b.fix ?? '') }));
  const seen = new Set<number>();
  const beats = (Array.isArray(obj.beats) ? obj.beats : [])
    .filter((v: any) => v && Number.isInteger(v.beat) && typeof v.ok === 'boolean' && (!known || known.has(v.beat)) && !seen.has(v.beat) && seen.add(v.beat))
    .map((v: any) => ({ beat: v.beat, ok: v.ok, ...(v.issue ? { issue: String(v.issue) } : {}) }));
  return { scores, bullets, beats };
}

export function formatHumanoidCritique(bullets: HumanoidCritique[]): string {
  return bullets.map((b) => `- beat ${b.beat} @ ${Math.round(b.tStartMs)}-${Math.round(b.tEndMs)}ms, ${b.bodyPart}: ${b.issue}${b.fix ? ` -> fix: ${b.fix}` : ''}`).join('\n');
}

export function meanHumanoidRubric(scores: Record<string, number>): number | undefined {
  const vals = HUMANOID_RUBRIC_KEYS.map((k) => scores[k]).filter((v): v is number => typeof v === 'number');
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : undefined;
}

/**
 * The server's background Tier 3 (judgeAndLearn), HUMANOID_TIER3. Tier 3 is not part of the combined reward; it feeds
 * the per-beat credit (verdicts, critique bullets), the legacy reward and the UI's rubric and critique text.
 * - 'full': gpt-5.5 (or JUDGE_MODEL), the behaviour before 2026-12-25: ~5-6 s, ~$0.03 per clip (~64% of a request's
 *   cost); its beat verdicts count in the per-beat credit.
 * - 'luna' (default): the same rubric, schema and sheet on gpt-6-luna (~2.6 s, ~$0.0004) for the UI's rubric and
 *   critique; its beat verdicts are near chance on the judge meta-benchmark (0.48 vs gpt-5.5's 0.60), so they stay
 *   out of the per-beat credit, which comes from Tier 1 and the Tier 2 beat predicates (docs/gen-bench.md).
 * - 'off': no Tier 3; the same credit as 'luna', no rubric or critique in the UI.
 */
export type Tier3Mode = 'full' | 'luna' | 'off';
export const TIER3_LUNA_MODEL = 'gpt-6-luna';
export const DEFAULT_TIER3_MODE: Tier3Mode = 'luna';
export function tier3Mode(env: Record<string, string | undefined> = process.env): Tier3Mode {
  const v = env.HUMANOID_TIER3?.trim().toLowerCase();
  return v === 'full' || v === 'luna' || v === 'off' ? v : v === '0' ? 'off' : DEFAULT_TIER3_MODE;
}
/** Whether a mode's beat verdicts count in the per-beat credit. */
export function tier3ModeCredit(mode: Tier3Mode): boolean {
  return mode === 'full';
}
/** Options for runHumanoidTier3 in a mode ('full' keeps resolveProvider's JUDGE_MODEL / gpt-5.5). */
export function tier3ModeOptions(mode: Tier3Mode): Tier3Options | undefined {
  return mode === 'luna' ? { model: TIER3_LUNA_MODEL } : undefined;
}

export async function runHumanoidTier3(input: HumanoidJudgeInput, opts: Tier3Options = {}): Promise<HumanoidTier3Detail> {
  const { provider } = resolveProvider(opts);
  const beatIdx = beatRanges(input.clip, input.decision).map((b) => b.index);
  const res = await callVision(
    {
      system: HUMANOID_JUDGE_SYSTEM,
      text: buildHumanoidJudgePrompt(input),
      images: input.sheetPng ? [input.sheetPng] : [],
      schemaName: 'humanoid_rubric',
      schema: HUMANOID_RUBRIC_SCHEMA,
    },
    opts,
  );
  const { scores, bullets, beats } = parseHumanoidRubric(res.json, beatIdx);
  return {
    scores,
    critique: formatHumanoidCritique(bullets),
    bullets,
    beats,
    model: res.model,
    provider,
    latencyMs: res.latencyMs,
    inputTokens: res.inputTokens,
    outputTokens: res.outputTokens,
    costUsd: estimateCost(res.model, res.inputTokens, res.outputTokens, opts.price, res.cachedTokens),
    costIsEstimate: true,
  };
}

// ---------------- pairwise ----------------

export interface ClipCandidate { clip: HumanoidClip; trace: JointTrace; decision?: SequenceDecision; sheetPng?: Buffer }

export interface ClipPairResult {
  winner: 'A' | 'B' | 'tie';
  /** order[0] shows A first, order[1] shows B first; values in A/B terms. */
  orders: ['A' | 'B' | 'tie', 'A' | 'B' | 'tie'];
  reasons: [string, string];
  latencyMs: number;
  costUsd: number;
  model: string;
}

function judgeClipOrder(prompt: string, first: ClipCandidate, second: ClipCandidate, opts: Tier3Options & { sheetNote?: string }): Promise<VisionResult> {
  const desc = (c: ClipCandidate, n: number) => {
    const beats = beatRanges(c.clip, c.decision);
    return `Candidate ${n} (${c.clip.durationMs} ms):\n${beatListText(beats)}\nNumeric summary:\n${numericSummary(c.clip, c.trace, beats)}`;
  };
  const images = first.sheetPng && second.sheetPng ? [first.sheetPng, second.sheetPng] : [];
  const text = [
    `Prompt: "${prompt}"`,
    'Two candidate animations for the same prompt. Decide which better performs the prompt with natural, grounded, readable motion. Answer "tie" only if they are genuinely equivalent.',
    images.length ? `Image 1 is candidate 1, image 2 is candidate 2. ${HUMANOID_SHEET_NOTE} ${opts.sheetNote ?? ''}` : '',
    desc(first, 1),
    desc(second, 2),
  ]
    .filter(Boolean)
    .join('\n\n');
  return callVision(
    { system: 'You are a senior character animator comparing two humanoid animations made from the same prompt. Name beat indices, time ranges and body parts in your reason.', text, images, schemaName: 'pairwise', schema: PAIR_SCHEMA },
    opts,
  );
}

/** Judges A vs B in both presentation orders; inconsistent verdicts become a tie. */
export async function compareClips(a: ClipCandidate, b: ClipCandidate, opts: Tier3Options & { sheetNote?: string } = {}): Promise<ClipPairResult> {
  const prompt = a.decision?.prompt ?? a.clip.prompt;
  const [ab, ba] = await Promise.all([judgeClipOrder(prompt, a, b, opts), judgeClipOrder(prompt, b, a, opts)]);
  const v1 = String((ab.json as any)?.better);
  const v2 = String((ba.json as any)?.better);
  const o1: 'A' | 'B' | 'tie' = v1 === '1' ? 'A' : v1 === '2' ? 'B' : 'tie';
  const o2: 'A' | 'B' | 'tie' = v2 === '1' ? 'B' : v2 === '2' ? 'A' : 'tie';
  const cost = (r: VisionResult) => estimateCost(r.model, r.inputTokens, r.outputTokens, opts.price);
  return {
    winner: o1 === o2 ? o1 : 'tie',
    orders: [o1, o2],
    reasons: [String((ab.json as any)?.reason ?? ''), String((ba.json as any)?.reason ?? '')],
    latencyMs: Math.max(ab.latencyMs, ba.latencyMs),
    costUsd: cost(ab) + cost(ba),
    model: ab.model,
  };
}
