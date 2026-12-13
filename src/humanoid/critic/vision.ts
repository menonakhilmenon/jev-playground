// Vision critic (docs/critic.md): a VLM (Responses API with images, gpt-5.5 by default) acting as a choreographer /
// animation director. It looks at temporal evidence (the evidence board: dense front + side strips, motion trails,
// speed curves) plus a per-count strip for dances, and returns specific, localised, actionable notes, not scores.
import { callVision } from '../../judge/tier3.js';
import { estimateCost } from '../../judge/pricing.js';
import type { HumanoidClip, SequenceDecision } from '../types.js';
import { planAnchor } from '../anchor/types.js';
import { BOARD_NOTE } from '../videojudge/evidence.js';
import { CRITIC_PARTS, type Critique, type CriticPart } from './types.js';
import { gridOf } from './context.js';

export const VISION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    looks_like: { type: 'string', description: 'One or two sentences: what the animation looks like now, as a choreographer would describe it, and the single biggest thing that makes it look wrong or weird.' },
    notes: {
      type: 'array',
      description: 'Up to 8 specific, actionable notes, most important first.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          t0_s: { type: 'number', description: 'Start of the problem (seconds, from the frame time labels).' },
          t1_s: { type: 'number', description: 'End of the problem (seconds).' },
          part: { type: 'string', enum: [...CRITIC_PARTS] },
          issue: { type: 'string', description: 'What is wrong, concretely (angles, heights, timing), compared with the real move.' },
          direction: { type: 'string', description: 'What to change, concretely (e.g. "raise the crossed wrists to belly height and push them forward 15 cm", "halve the squat depth", "the head should bob on every count").' },
          severity: { type: 'string', enum: ['minor', 'major', 'critical'] },
          confidence: { type: 'number', description: '0..1' },
        },
        required: ['t0_s', 't1_s', 'part', 'issue', 'direction', 'severity', 'confidence'],
      },
    },
  },
  required: ['looks_like', 'notes'],
};

export const VISION_SYSTEM = [
  'You are a choreographer and senior animation director giving notes on a 3D animation of a plain wooden mannequin.',
  'You know what the real move looks like (music videos, dance classes, motion capture). Compare the animation with the real thing and with how real people move.',
  'Give specific, actionable notes the animator can execute: key-pose angles of a body part at a moment, stance width and squat depth, bounce depth on the count, foot lift, hit sharpness on the count, timing (early / late), torso and head follow-through, arm paths, loop size.',
  'Localise every note in time (seconds from the frame labels) and to one body part. Do not give scores. Do not praise. Do not invent problems that the frames do not show.',
].join(' ');

export interface VisionCriticInput {
  decision: SequenceDecision;
  clip: HumanoidClip;
  /** Evidence board (rendered) of the clip. */
  board: Buffer;
  /** Per-count / key-moment strip (labelled), optional. */
  strip?: Buffer;
  feedback?: string;
}

export interface VisionCriticResult { looksLike: string; critiques: Critique[]; latencyMs: number; costUsd: number; model: string }

const SEV = { minor: 0.3, major: 0.65, critical: 0.95 } as const;

export async function visionCritic(x: VisionCriticInput, opts: { model?: string; timeoutMs?: number } = {}): Promise<VisionCriticResult> {
  const anchor = planAnchor(x.decision.plan);
  const grid = gridOf(x.clip);
  const card = anchor?.card;
  const text = [
    `Prompt: ${JSON.stringify(x.decision.prompt)}. Duration ${(x.clip.durationMs / 1000).toFixed(2)} s.`,
    card ? `The move is ${card.name}: ${card.summary}\nWhat makes it recognisable: ${card.defining.map((d) => `- ${d}`).join('\n')}\nCommon mistakes: ${card.mistakes.map((d) => `- ${d}`).join('\n')}` : '',
    grid ? `It is danced on a ${grid.bpm} bpm count: the first downbeat is at ${(grid.t0Ms / 1000).toFixed(2)} s, one count every ${Math.round(grid.countMs)} ms, ${grid.counts} counts.` : '',
    `Image 1 is the evidence board. ${BOARD_NOTE}`,
    x.strip ? 'Image 2 is a strip of frames at the counts / key moments (labels give the count and the key pose the move should show there).' : '',
    x.feedback ? `The user said: ${JSON.stringify(x.feedback)}. Address it first.` : '',
    'What would you tell the animator to change so it looks like the real thing and moves like a real person?',
  ].filter(Boolean).join('\n');
  const model = opts.model ?? process.env.CRITIC_VISION_MODEL ?? 'gpt-5.5';
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const v = await callVision({ system: VISION_SYSTEM, text, images: x.strip ? [x.board, x.strip] : [x.board], schemaName: 'animation_notes', schema: VISION_SCHEMA }, { model, reasoningEffort: 'low', maxOutputTokens: 6000, timeoutMs: opts.timeoutMs ?? 150_000 });
      const j = v.json as { looks_like: string; notes: Array<{ t0_s: number; t1_s: number; part: string; issue: string; direction: string; severity: keyof typeof SEV; confidence: number }> };
      const D = x.clip.durationMs;
      const critiques: Critique[] = (j.notes ?? []).slice(0, 8).map((n, i) => ({
        critic: 'vision', t0: Math.max(0, Math.round(Math.min(n.t0_s, n.t1_s) * 1000)), t1: Math.min(D, Math.round(Math.max(n.t0_s, n.t1_s) * 1000)),
        part: ((CRITIC_PARTS as readonly string[]).includes(n.part) ? n.part : 'whole') as CriticPart,
        issue: n.issue, direction: n.direction, severity: SEV[n.severity] ?? 0.5, confidence: Math.max(0, Math.min(1, n.confidence)), ref: `vision:${i}`,
      }));
      return { looksLike: j.looks_like, critiques, latencyMs: v.latencyMs, costUsd: estimateCost(model, v.inputTokens ?? 0, v.outputTokens ?? 0), model: v.model };
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}
