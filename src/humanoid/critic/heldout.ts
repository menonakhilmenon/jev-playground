// Held-out judges for the acceptance rule (docs/critic.md): judges the loop never optimises, so an edit that games one
// critic is caught. Fast mode: the evidence-board Decisions judge (videojudge videoAbsolute) on the browser-free stick
// board, before vs after. Quality mode: gpt-6.3-astra pairwise on rendered evidence boards in both presentation orders
// (the best single judge on the meta-benchmark, docs/judges.md); an order-inconsistent answer is a tie.
import type { HumanoidClip } from '../types.js';
import { sampleTrace } from '../sample.js';
import { recommendedSampleCount } from '../judge/checks.js';
import type { HeldOutResult } from './types.js';

export async function stickBoard(clip: HumanoidClip): Promise<Buffer> {
  const { evidenceBoard } = await import('../videojudge/evidence.js');
  return (await evidenceBoard(clip, sampleTrace(clip, Math.max(48, recommendedSampleCount(clip))))).png;
}

export async function renderedBoard(clip: HumanoidClip, frames: (clip: HumanoidClip, times: number[], view: 'front34' | 'side', size: { width: number; height: number }) => Promise<Buffer[]>): Promise<Buffer> {
  const { evidenceBoard } = await import('../videojudge/evidence.js');
  const capturer = { frames: (c: HumanoidClip, t: number[], o?: { view?: 'front34' | 'side' | 'front'; width?: number; height?: number }) => frames(c, t, (o?.view === 'side' ? 'side' : 'front34'), { width: o?.width ?? 380, height: o?.height ?? 456 }) };
  return (await evidenceBoard(clip, sampleTrace(clip, Math.max(48, recommendedSampleCount(clip))), { capturer })).png;
}

/** Score of one clip on the evidence-board Decisions judge (0.5 motion + 0.5 intent). Cached per clip id. */
const absCache = new Map<string, Promise<{ s: number; costUsd: number; motion: number; intent: number }>>();
export function videoAbsScore(prompt: string, clip: HumanoidClip): Promise<{ s: number; costUsd: number; motion: number; intent: number }> {
  const k = `${clip.id}|${prompt}`;
  let p = absCache.get(k);
  if (!p) {
    p = (async () => {
      const { videoAbsolute } = await import('../videojudge/judge.js');
      const r = await videoAbsolute(prompt, await stickBoard(clip));
      return { s: 0.5 * r.motion + 0.5 * r.intent, costUsd: r.costUsd, motion: r.motion, intent: r.intent };
    })();
    p.catch(() => absCache.delete(k));
    absCache.set(k, p);
    if (absCache.size > 200) absCache.delete(absCache.keys().next().value!);
  }
  return p;
}

/** Fast held-out check: the after clip may not score lower than the before clip by more than `tol`. */
export async function heldOutVideoAbs(prompt: string, before: HumanoidClip, after: HumanoidClip, tol = 0.03): Promise<HeldOutResult> {
  const t0 = performance.now();
  const [a, b] = await Promise.all([videoAbsScore(prompt, before), videoAbsScore(prompt, after)]);
  return { kind: 'video_abs', before: a.s, after: b.s, ok: b.s >= a.s - tol, detail: { motionBefore: +a.motion.toFixed(3), motionAfter: +b.motion.toFixed(3), intentBefore: +a.intent.toFixed(3), intentAfter: +b.intent.toFixed(3) }, latencyMs: performance.now() - t0, costUsd: a.costUsd + b.costUsd };
}

/** Quality held-out check: astra pairwise, both orders; rejected only when it prefers the before clip overall. */
export async function heldOutAstra(prompt: string, boardBefore: Buffer, boardAfter: Buffer, model = process.env.CRITIC_HELDOUT_MODEL ?? 'gpt-6.3-astra'): Promise<HeldOutResult> {
  const t0 = performance.now();
  const { videoPairOnce, combineOrders, PAIR_KEYS } = await import('../videojudge/judge.js');
  const [ab, ba] = await Promise.all([videoPairOnce(prompt, boardBefore, boardAfter, { model }), videoPairOnce(prompt, boardAfter, boardBefore, { model })]);
  const v = combineOrders(ab.json, ba.json, PAIR_KEYS);
  const verdict = v.overall === 'b' ? 'after' : v.overall === 'a' ? 'before' : 'tie';
  return { kind: 'astra_pair', verdict, ok: verdict !== 'before', detail: { natural: v.natural, matches_prompt: v.matches_prompt, overall: v.overall }, latencyMs: performance.now() - t0, costUsd: ab.costUsd + ba.costUsd };
}
