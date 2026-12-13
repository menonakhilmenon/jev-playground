// Reference-aware check (docs/anchor.md): "given what <move> really looks like, does the clip show it?". The other
// judges compare the render with the SCRIPT (per-beat "shows X") or with the prompt words (matches_prompt); a script
// that misdescribes a named move passes them. This check is told the move card's defining features and key poses
// and looks at the contact sheet (and, when given, one frame per anchored beat). In the gangnam probe a VLM told what
// the real dance looks like followed the user's verdict (out/ratings/bootstrap.md).
import { callDecisions, type CallOptions, type DecisionQuestion } from '../../decide/client.js';
import type { MoveCard, MoveReferenceResult } from '../anchor/types.js';

/** Calibrated on the anchor eval (out/anchor, n = 59 clips): the check scores low in absolute terms (a 3x3 sheet of a
 * small mannequin), Spearman 0.55 with an independent "looks like the move" judge; 0.3 agrees best (0.76) with that
 * judge's >= 4 ("clearly recognisable"); 0.5 agreed 0.68 and failed 78% of clips. */
export const MOVE_REFERENCE_PASS = 0.3;

export interface MoveReferenceInput {
  card: MoveCard;
  prompt: string;
  sheetPng: Buffer;
  sheetNote?: string;
  /** One frame per anchored beat at its key moment, with the key pose it should show. */
  keyFrames?: { key: string; png: Buffer }[];
}
export interface MoveReferenceOptions { callFn?: typeof callDecisions; call?: CallOptions }

/** Questions for one check. Pure; exported for tests. */
export function moveReferenceQuestions(input: Pick<MoveReferenceInput, 'card' | 'keyFrames'>): DecisionQuestion[] {
  const { card } = input;
  const feats = card.defining.map((f) => `- ${f}`).join('\n');
  const qs: DecisionQuestion[] = [
    { type: 'predicate', name: 'move_overall', instructions: `${card.name} really looks like this: ${card.summary}\nWhat makes it recognisable:\n${feats}\nWould someone who knows ${card.name} recognise it in this animation (the character visibly performs the real move, not just a generic dance or gesture)?` },
    ...card.defining.map((f, k): DecisionQuestion => ({ type: 'predicate', name: `move_feat_${k}`, instructions: `Is this defining feature of ${card.name} clearly visible in the animation: "${f}"?` })),
  ];
  (input.keyFrames ?? []).forEach((f, k) => {
    const kp = card.keyPoses.find((x) => x.id === f.key);
    if (kp) qs.push({ type: 'predicate', name: `move_key_${k}`, instructions: `Image ${k + 2} should show the key pose "${kp.name}" of ${card.name}: ${kp.summary} Does the character in image ${k + 2} hold that pose (shape of the arms and legs; ignore small differences)?` });
  });
  return qs;
}

/** Combine answers into the result. Pure; exported for tests. */
export function mapMoveReference(card: MoveCard, byName: Record<string, { type: string; probability?: number }>, keyCount = 0): Pick<MoveReferenceResult, 'p' | 'features' | 'score' | 'pass'> {
  const p = (n: string) => { const a = byName[n]; return a?.type === 'predicate' && Number.isFinite(a.probability) ? (a.probability as number) : undefined; };
  const overall = p('move_overall') ?? 0;
  const features = card.defining.map((text, k) => ({ text, p: p(`move_feat_${k}`) ?? 0 }));
  const keys = Array.from({ length: keyCount }, (_, k) => p(`move_key_${k}`)).filter((x): x is number => x !== undefined);
  const parts = [...features.map((f) => f.p), ...keys];
  const mean = parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : overall;
  const score = 0.5 * overall + 0.5 * mean;
  return { p: overall, features, score, pass: score >= MOVE_REFERENCE_PASS };
}

export async function runMoveReference(input: MoveReferenceInput, opts: MoveReferenceOptions = {}): Promise<MoveReferenceResult> {
  const t0 = performance.now();
  const keyFrames = input.keyFrames ?? [];
  const r = await (opts.callFn ?? callDecisions)({
    input: [
      { role: 'developer', content: `You judge whether a character animation (a plain wooden mannequin: no face, no fingers, no props) shows a specific, well-known move: ${input.card.name}. Compare with what the REAL move looks like, as described, not with any script. Left and right are the character's own.` },
      { role: 'user', content: [`Prompt: ${JSON.stringify(input.prompt)}`, 'Image 1: a 3x3 contact sheet of the animation (time runs left to right, top to bottom).', input.sheetNote ?? '', ...(keyFrames.length ? [`Images 2-${keyFrames.length + 1}: single frames at the key moments, three-quarter front view (the character's own LEFT side appears on the RIGHT of the image).`] : [])].filter(Boolean).join('\n') },
    ],
    questions: moveReferenceQuestions({ card: input.card, keyFrames }),
    images: [{ data: input.sheetPng }, ...keyFrames.map((f) => ({ data: f.png }))],
  }, { timeoutMs: 45_000, ...opts.call });
  return { cardId: input.card.id, name: input.card.name, ...mapMoveReference(input.card, r.byName, keyFrames.length), latencyMs: performance.now() - t0, costUsd: r.costUsd };
}
