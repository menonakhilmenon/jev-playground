// Decision-model critic (docs/critic.md): cheap, calibrated predicates per count / beat and per part on rendered
// frames (Decisions API, gpt-6-luna). Questions come from the move card (one per defining feature, one per common
// mistake, one per expected key pose at its count) or the script (one per beat action), plus generic motion-quality
// predicates read off the motion-trails / speed panels. It also ranks candidate edits (a choice question, options in
// the proposer's order) and compares before / after renders in both presentation orders (an accept vote).
import { callDecisions, type CallOptions, type DecisionAnswer, type DecisionQuestion } from '../../decide/client.js';
import type { HumanoidClip, SequenceDecision } from '../types.js';
import { planAnchor } from '../anchor/types.js';
import type { Moment } from './context.js';
import { gridOf } from './context.js';
import type { Critique, CriticPart } from './types.js';

export interface DecisionCriticInput {
  decision: SequenceDecision;
  clip: HumanoidClip;
  moments: Moment[];
  /** Front frames at the moments (same order), and side frames at `sideMoments`. */
  front: Buffer[];
  side: Buffer[];
  sideMoments: Moment[];
  /** Motion trails + speed curves panel of the clip (pure SVG render, no browser). */
  trails?: Buffer;
  /** User feedback (the user critic). */
  feedback?: string;
}

export interface Predicate { name: string; text: string; kind: 'feature' | 'mistake' | 'key' | 'beat' | 'generic' | 'feedback'; part: CriticPart; t0: number; t1: number; weight: number }

export interface DecisionCriticResult {
  score: number;
  parts: Record<string, number>;
  /** P(true) per predicate (mistakes: P(the mistake is made)). */
  probs: Record<string, number>;
  predicates: Predicate[];
  critiques: Critique[];
  latencyMs: number;
  costUsd: number;
}

export function partOfText(s: string): CriticPart {
  const t = s.toLowerCase();
  const left = /\bleft\b/.test(t), right = /\bright\b/.test(t);
  if (/\b(wrist|hand|arm|elbow|lasso|rein|palm|fist|finger|shoulder)s?\b/.test(t)) return left && !right ? 'left_arm' : right && !left ? 'right_arm' : 'whole';
  if (/\b(knee|leg|feet|foot|stance|straddle|squat|gallop|hop|step|ankle|heel|toe|hip)s?\b/.test(t)) return 'legs';
  if (/\b(torso|chest|spine|upper body|lean|back)\b/.test(t)) return 'spine';
  if (/\b(head|chin|face|gaze)\b/.test(t)) return 'head';
  if (/\b(rhythm|beat|count|tempo|timing|bounce)\b/.test(t)) return 'timing';
  return 'whole';
}

/** The predicates for a clip (pure). Frame indices: images 1..F are the front frames, F+1..F+S the side frames. */
export function buildPredicates(d: SequenceDecision, clip: HumanoidClip, moments: Moment[], feedback?: string): Predicate[] {
  const out: Predicate[] = [];
  const anchor = planAnchor(d.plan);
  const grid = gridOf(clip);
  const D = clip.durationMs;
  const run = grid ? { t0: Math.round(grid.t0Ms), t1: Math.round(grid.t0Ms + grid.counts * grid.countMs) } : { t0: 0, t1: D };
  if (anchor) {
    const c = anchor.card;
    c.defining.forEach((f, i) => out.push({ name: `feat_${i}`, text: f, kind: 'feature', part: partOfText(f), ...run, weight: 1 }));
    c.mistakes.forEach((m, i) => out.push({ name: `mist_${i}`, text: m, kind: 'mistake', part: partOfText(m), ...run, weight: 0.6 }));
    moments.forEach((m, i) => {
      if (!m.key) return;
      const k = c.keyPoses.find((x) => x.id === m.key);
      if (k) out.push({ name: `key_${i}`, text: `${k.name}: ${k.summary}`, kind: 'key', part: 'whole', t0: m.t - 150, t1: m.t + 150, weight: 0.8 });
    });
  } else if (d.plan.script) {
    d.plan.script.beats.forEach((b, i) => {
      const ms = moments.filter((m) => m.beat === i);
      if (ms.length) out.push({ name: `beat_${i}`, text: `${b.action} (${Object.entries(b.body).filter(([, v]) => v && !/^hold/i.test(v)).map(([p, v]) => `${p}: ${v}`).join('; ')})`.slice(0, 400), kind: 'beat', part: 'whole', t0: Math.min(...ms.map((m) => m.t)) - 200, t1: Math.max(...ms.map((m) => m.t)) + 200, weight: 1 });
    });
  }
  const what = anchor ? `the real ${anchor.card.name}` : JSON.stringify(d.prompt);
  out.push({ name: 'g_recognisable', text: `Someone who knows ${what} would recognise it from these frames.`, kind: 'generic', part: 'whole', t0: 0, t1: D, weight: 1.2 });
  out.push({ name: 'g_natural', text: 'Every pose looks natural for a real person: no awkward, stiff, over-extended or exaggerated joint angles (for example a squat far deeper or a stance far wider than a real person would hold).', kind: 'generic', part: 'whole', t0: 0, t1: D, weight: 1 });
  out.push({ name: 'g_balance', text: 'In every frame the body weight is believably over the feet (balanced, not falling).', kind: 'generic', part: 'legs', t0: 0, t1: D, weight: 0.6 });
  out.push({ name: 'g_alive', text: 'The torso and head visibly move with the motion (in the trails panel the head and hips trails are not flat dots; the speed curves of head and hips are not flat), instead of a rigid upper body.', kind: 'generic', part: 'spine', ...run, weight: 0.8 });
  out.push({ name: 'g_overlap', text: 'In the speed curves, body parts start and stop at slightly different times (overlap), rather than every curve rising and falling at exactly the same instants.', kind: 'generic', part: 'whole', ...run, weight: 0.6 });
  if (grid) out.push({ name: 'g_bounce', text: 'The hips trail shows a clear rhythmic up-and-down bounce on the beat (a dancer\'s groove), not a flat line.', kind: 'generic', part: 'legs', ...run, weight: 0.8 });
  if (feedback) out.push({ name: 'fb', text: `The animation satisfies this note from the user: ${JSON.stringify(feedback)}.`, kind: 'feedback', part: partOfText(feedback), t0: 0, t1: D, weight: 1.5 });
  return out;
}

const FRAME_NOTE = (moments: Moment[], side: Moment[], trails: boolean) => [
  `Images 1-${moments.length} are front 3/4 frames of ONE animation of a plain wooden mannequin, in time order: ${moments.map((m, i) => `image ${i + 1} = ${m.label} at ${(m.t / 1000).toFixed(2)} s`).join('; ')}.`,
  side.length ? `Images ${moments.length + 1}-${moments.length + side.length} are side views (the character faces image right) at ${side.map((m) => `${(m.t / 1000).toFixed(2)} s`).join(', ')}.` : '',
  trails ? `The last image shows MOTION TRAILS (paths of head, wrists, ankles, hips; a dot every 100 ms) and SPEED CURVES over time.` : '',
  'Left and right are the character\'s own.',
].filter(Boolean).join(' ');

function questionText(p: Predicate, moments: Moment[]): string {
  switch (p.kind) {
    case 'feature': return `Defining feature of the move: "${p.text}" Is it clearly visible in this animation?`;
    case 'mistake': return `Common mistake: "${p.text}" Does this animation make that mistake?`;
    case 'key': {
      const i = Number(p.name.split('_')[1]);
      return `Image ${i + 1} (${moments[i]?.label}): does the pose match this key pose of the move: "${p.text}"? Judge the arms, legs and torso shape, not the face.`;
    }
    case 'beat': return `Does the animation clearly perform this action, as directed: ${p.text}?`;
    default: return p.text;
  }
}

const p = (a: DecisionAnswer | undefined): number | undefined => (a?.type === 'predicate' ? a.probability : undefined);

export interface DecisionCriticOptions { call?: CallOptions; callFn?: typeof callDecisions }

export async function decisionCritic(x: DecisionCriticInput, opts: DecisionCriticOptions = {}): Promise<DecisionCriticResult> {
  const preds = buildPredicates(x.decision, x.clip, x.moments, x.feedback);
  const images = [...x.front, ...x.side, ...(x.trails ? [x.trails] : [])].map((data) => ({ data }));
  const questions: DecisionQuestion[] = preds.map((q) => ({ type: 'predicate', name: q.name, instructions: questionText(q, x.moments) }));
  const anchor = planAnchor(x.decision.plan);
  const r = await (opts.callFn ?? callDecisions)({
    input: [
      { role: 'developer', content: 'You are a strict choreographer and animation director checking a rendered animation against what it must look like. Answer each question from the images only.' },
      { role: 'user', content: [`Prompt: ${JSON.stringify(x.decision.prompt)}.`, anchor ? `The move: ${anchor.card.name}. ${anchor.card.summary}` : '', FRAME_NOTE(x.moments, x.sideMoments, !!x.trails)].filter(Boolean).join('\n') },
    ],
    questions,
    images,
  }, { timeoutMs: 60_000, maxRetries: 3, ...opts.call });
  const probs: Record<string, number> = {};
  for (const q of preds) { const v = p(r.byName[q.name]); if (v !== undefined) probs[q.name] = v; }
  const good = (q: Predicate) => (q.kind === 'mistake' ? 1 - probs[q.name] : probs[q.name]);
  const group = (kinds: Predicate['kind'][]) => {
    const qs = preds.filter((q) => kinds.includes(q.kind) && probs[q.name] !== undefined);
    const w = qs.reduce((a, q) => a + q.weight, 0);
    return w ? qs.reduce((a, q) => a + q.weight * good(q), 0) / w : undefined;
  };
  const parts: Record<string, number> = {};
  const G: Array<[string, Predicate['kind'][], number]> = [['features', ['feature', 'beat'], 0.35], ['mistakes', ['mistake'], 0.15], ['keys', ['key'], 0.2], ['generic', ['generic'], 0.3], ['feedback', ['feedback'], 0.3]];
  let s = 0, w = 0;
  for (const [name, kinds, wt] of G) { const v = group(kinds); if (v !== undefined) { parts[name] = v; s += wt * v; w += wt; } }
  const critiques: Critique[] = [];
  for (const q of preds) {
    const g = good(q);
    if (g === undefined || g >= 0.5) continue;
    critiques.push({
      critic: q.kind === 'feedback' ? 'user' : 'decision', t0: Math.max(0, q.t0), t1: Math.min(x.clip.durationMs, q.t1), part: q.part, ref: q.name,
      issue: q.kind === 'mistake' ? `makes the mistake: ${q.text}` : q.kind === 'key' ? `does not match the key pose ${q.text.split(':')[0]}` : `not visible: ${q.text}`,
      direction: q.kind === 'mistake' ? `avoid: ${q.text}` : q.text,
      severity: Math.min(1, (0.5 - g) * 2 * (q.weight >= 1 ? 1 : 0.8) + 0.2), confidence: Math.abs(0.5 - g) * 2,
    });
  }
  return { score: w ? s / w : 0.5, parts, probs, predicates: preds, critiques, latencyMs: r.latencyMs, costUsd: r.costUsd };
}

/** Rank candidate edits: P(each option is the most helpful), options in the given (fixed) order. */
export async function rankEdits(prompt: string, notes: string[], options: Array<{ id: string; label: string }>, images: Buffer[], opts: DecisionCriticOptions = {}): Promise<{ probs: Record<string, number>; costUsd: number; latencyMs: number }> {
  if (options.length < 2) return { probs: Object.fromEntries(options.map((o) => [o.id, 1])), costUsd: 0, latencyMs: 0 };
  const r = await (opts.callFn ?? callDecisions)({
    input: [
      { role: 'developer', content: 'You are an animation director choosing the next small fix for an animation.' },
      { role: 'user', content: `Prompt: ${JSON.stringify(prompt)}. The frames show the current animation in time order. Notes from the reviewers:\n${notes.map((n) => `- ${n}`).join('\n')}` },
    ],
    questions: [{ type: 'choice', name: 'best_edit', instructions: 'Which ONE edit would most improve the animation (look more like the real thing, more natural), given the frames and the notes?', choices: options.map((o) => ({ value: o.id, description: o.label })) }],
    images: images.map((data) => ({ data })),
  }, { timeoutMs: 45_000, maxRetries: 3, ...opts.call });
  const a = r.byName.best_edit;
  const probs: Record<string, number> = {};
  if (a?.type === 'choice') for (const x of a.probabilities) probs[x.value] = x.probability;
  return { probs, costUsd: r.costUsd, latencyMs: r.latencyMs };
}

/**
 * Accept vote: before vs after frames, both presentation orders; returns P(after is better) averaged over orders and
 * whether the two orders agree.
 */
export async function compareBeforeAfter(prompt: string, before: Buffer, after: Buffer, opts: DecisionCriticOptions = {}): Promise<{ pAfter: number; consistent: boolean; costUsd: number; latencyMs: number }> {
  const ask = (first: Buffer, second: Buffer) => (opts.callFn ?? callDecisions)({
    input: [
      { role: 'developer', content: 'You are a choreographer comparing two versions of the same animation.' },
      { role: 'user', content: `Prompt: ${JSON.stringify(prompt)}. Image 1 shows version 1 (frames in time order), image 2 shows version 2 at the same moments.` },
    ],
    questions: [{ type: 'choice', name: 'better', instructions: 'Which version looks more like the real thing and moves more like a real person?', choices: [{ value: 'v1', description: 'version 1 (image 1)' }, { value: 'v2', description: 'version 2 (image 2)' }, { value: 'same', description: 'no visible difference in quality' }] }],
    images: [{ data: first }, { data: second }],
  }, { timeoutMs: 45_000, maxRetries: 3, ...opts.call });
  const [ab, ba] = await Promise.all([ask(before, after), ask(after, before)]);
  const pv = (r: Awaited<ReturnType<typeof ask>>, v: string) => { const a = r.byName.better; return a?.type === 'choice' ? a.probabilities.find((x) => x.value === v)?.probability ?? 0 : 0; };
  const p1 = pv(ab, 'v2') + 0.5 * pv(ab, 'same'), p2 = pv(ba, 'v1') + 0.5 * pv(ba, 'same');
  return { pAfter: (p1 + p2) / 2, consistent: (p1 - 0.5) * (p2 - 0.5) > 0, costUsd: ab.costUsd + ba.costUsd, latencyMs: Math.max(ab.latencyMs, ba.latencyMs) };
}
