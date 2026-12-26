// Shared by scripts/judge-noise.ts and scripts/gen-bench.ts (--rejudge, --ab-compile): judge a saved decision the way
// the server's background judge does (judgeAndLearn: rendered contact sheet, move card + key frames for anchored
// prompts, Tier 1, Tier 2, the stick evidence board, realism v2), but with k samples per LLM part and an answer cache,
// without Tier 3 (not in the combined score) and without touching any learner. docs/gen-bench.md "Measurement".
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HumanoidClip, SequenceDecision, BodyPart } from '../src/humanoid/types.js';
import type { JudgeCache } from '../src/humanoid/judge/sampling.js';

export const HARD_CHECKS = new Set(['floor_penetration', 'limb_through_body', 'bone_length_stability', 'anatomically_impossible']);

export interface ClipJudge {
  clipHash: string;
  sheetHash?: string;
  boardHash?: string;
  quality: number;
  combined: number;
  intent?: number;
  motion?: number;
  gated: boolean;
  /** Component values the combined score used (0..1). */
  parts: Record<string, number>;
  matchesPrompt?: number;
  realismLogit?: number;
  realismScore?: number;
  tier1Pass: number;
  tier1N: number;
  hardFails: string[];
  softFails: string[];
  samples: number;
  costUsd: number;
  errors: string[];
}

/** Content hash of a compiled clip (everything but its id). */
export function clipHash(clip: HumanoidClip): string {
  const { id: _id, ...rest } = clip as HumanoidClip & Record<string, unknown>;
  return createHash('sha1').update(JSON.stringify(rest)).digest('hex').slice(0, 16);
}

const sha = (b?: Buffer) => (b ? createHash('sha1').update(b).digest('hex').slice(0, 16) : undefined);

export interface JudgeCtx {
  compile(d: SequenceDecision): HumanoidClip;
  /** Rendered inputs of a clip (sheet: headless Chrome, as the server; board: browser-free stick board). Memoised by clip hash. */
  inputs(d: SequenceDecision, clip: HumanoidClip): Promise<{ sheetPng?: Buffer; videoBoard: Buffer; moveCard?: unknown; keyFrames?: { key: string; png: Buffer }[] }>;
  judge(d: SequenceDecision, clip: HumanoidClip, opts?: { samples?: number; cache?: JudgeCache }): Promise<ClipJudge>;
  /**
   * Blind pairwise of two clips of the same prompt (rendered evidence boards, both orders, an order disagreement is a
   * tie: videojudge/judge.ts videoPairOnce + combineOrders). 'a' / 'b' / 'tie' per question. Cached by board bytes.
   */
  pairwise(prompt: string, a: HumanoidClip, b: HumanoidClip, opts?: { model?: string; cache?: JudgeCache }): Promise<{ verdicts: Record<string, 'a' | 'b' | 'tie'>; costUsd: number }>;
  close(): Promise<void>;
}

/** A judge context on a throwaway learner state (a HumanoidService for its capturer and anchor inputs only). */
export async function openJudgeCtx(log: (m: string) => void = () => {}): Promise<JudgeCtx> {
  if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
  const { HumanoidService } = await import('../src/server/humanoid.js');
  const { compileWithEdits } = await import('../src/humanoid/critic/edits.js');
  const { judgeHumanoid, recommendedSampleCount } = await import('../src/humanoid/judge/index.js');
  const { sampleTrace, poseMeta } = await import('../src/humanoid/index.js');
  const { evidenceBoard } = await import('../src/humanoid/videojudge/evidence.js');
  const { denseTrace } = await import('../src/humanoid/realism/augment.js');
  const work = mkdtempSync(join(tmpdir(), 'judge-measure-'));
  const statePath = join(work, 'state.json');
  if (existsSync('out/bench/baseline/state-start.json')) copyFileSync('out/bench/baseline/state-start.json', statePath);
  const svc = new HumanoidService({ statePath, benchPath: join(work, 'bench.json'), sheetDir: join(work, 'sheets'), log: (m) => { if (/failed|error|unavailable/i.test(m)) log(m); } }) as any;
  const poseLibrary: Partial<Record<BodyPart, string[]>> = {};
  for (const p of poseMeta()) (poseLibrary[p.part as BodyPart] ??= []).push(p.name);
  const memo = new Map<string, Promise<Awaited<ReturnType<JudgeCtx['inputs']>>>>();
  const inputs: JudgeCtx['inputs'] = (d, clip) => {
    const key = clipHash(clip) + ((d.plan as { anchor?: unknown }).anchor ? ':a' : '');
    let p = memo.get(key);
    if (!p) {
      p = (async () => {
        const sheetPng: Buffer | undefined = await svc.contactSheet(clip);
        const anchor = await svc.anchorJudgeInputs(d, clip, true);
        const videoBoard = (await evidenceBoard(clip, denseTrace(clip))).png;
        return { sheetPng, videoBoard, ...anchor };
      })();
      memo.set(key, p);
      if (memo.size > 64) memo.delete(memo.keys().next().value!);
    }
    return p;
  };
  return {
    compile: (d) => compileWithEdits(d),
    inputs,
    async judge(d, clip, opts = {}) {
      const inp = await inputs(d, clip);
      const trace = sampleTrace(clip, recommendedSampleCount(clip));
      const j = await judgeHumanoid({ clip, trace, decision: d, poseLibrary, ...(inp as object) } as never, { tier2: true, tier3: false, samples: opts.samples ?? 1, cache: opts.cache });
      const hardFails = j.tier1.filter((c) => !c.pass && HARD_CHECKS.has(c.name)).map((c) => c.name);
      return {
        clipHash: clipHash(clip), sheetHash: sha(inp.sheetPng), boardHash: sha(inp.videoBoard),
        quality: j.combined.score * (hardFails.length ? 0.5 : 1), combined: j.combined.score, intent: j.combined.intent, motion: j.combined.motion, gated: j.combined.gated,
        parts: j.combined.parts, matchesPrompt: j.tier2?.find((r) => r.name === 'matches_prompt')?.probability,
        realismLogit: j.realismV2?.logit, realismScore: j.realismV2?.score,
        tier1Pass: j.tier1.filter((c) => c.pass).length, tier1N: j.tier1.length, hardFails, softFails: j.tier1.filter((c) => !c.pass && !HARD_CHECKS.has(c.name)).map((c) => c.name),
        samples: opts.samples ?? 1, costUsd: j.costUsd, errors: j.errors.map((e) => `${e.tier}: ${e.message.slice(0, 160)}`),
      };
    },
    async pairwise(prompt, a, b, opts = {}) {
      const { renderedBoard } = await import('../src/humanoid/critic/heldout.js');
      const { videoPairOnce, combineOrders } = await import('../src/humanoid/videojudge/judge.js');
      const { requestKey } = await import('../src/humanoid/judge/sampling.js');
      const frames = (c: HumanoidClip, t: number[], v: 'front34' | 'side', size: { width: number; height: number }) => svc.captureFrames(c, t, v, size);
      const [ba, bb] = [await renderedBoard(a, frames), await renderedBoard(b, frames)];
      const model = opts.model ?? 'gpt-6.3-astra';
      const once = async (x: Buffer, y: Buffer) => {
        const k = requestKey('vpair', x, y, prompt, model);
        const hit = opts.cache?.get(k) as { json: Record<string, string>; costUsd: number } | undefined;
        if (hit) return { ...hit, costUsd: 0 };
        const r = await videoPairOnce(prompt, x, y, { model });
        opts.cache?.set(k, { json: r.json, costUsd: r.costUsd });
        return r;
      };
      const [ab, ba2] = await Promise.all([once(ba, bb), once(bb, ba)]);
      return { verdicts: combineOrders(ab.json, ba2.json, ['matches_prompt', 'natural', 'overall']), costUsd: ab.costUsd + ba2.costUsd };
    },
    close: async () => { await svc.close?.(); },
  };
}

/** Run async jobs with a concurrency limit, in order of the input. */
export async function pool<T, R>(xs: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(xs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => {
    while (next < xs.length) { const i = next++; out[i] = await fn(xs[i], i); }
  }));
  return out;
}

export const readJson = <T,>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;
