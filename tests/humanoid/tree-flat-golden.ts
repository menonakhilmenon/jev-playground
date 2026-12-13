// Flat-mode golden (docs/tree.md): the Decisions provider's requests and decisions with the tree off, for fixed plans and
// a deterministic fake API. Recorded BEFORE the tree mode existed; the tree test checks flat mode still matches it.
//   UPDATE_TREE_GOLDEN=1 npx vitest run tests/humanoid/tree.test.ts   (re-record; only when flat mode is meant to change)
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { HumanoidDecisionsProvider } from '../../src/humanoid/direct/index.js';
import type { SequenceDecision } from '../../src/humanoid/types.js';
import { FAKE_POSES } from './direct-fixtures.js';

const h = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 16);

/** Deterministic answers: the choice and its confidence follow a hash of the question name. */
export function fakeAnswer(q: { name: string; type: string; choices?: { value: string }[]; levels?: unknown[] }) {
  const x = parseInt(h(q.name).slice(0, 8), 16);
  if (q.type === 'predicate') return { type: 'predicate', name: q.name, probability: 0.55 + (x % 40) / 100 };
  if (q.type === 'choice') {
    const vals = q.choices!.map((c) => c.value);
    const i = x % vals.length;
    const p = 0.5 + (x % 37) / 100;
    const rest = (1 - p) / Math.max(1, vals.length - 1);
    return { type: 'choice', name: q.name, choice: vals[i], confidence: p, probabilities: vals.map((v, k) => ({ value: v, probability: k === i ? p : rest })) };
  }
  return { type: 'refusal', name: q.name };
}

export function fakeFetch(bodies: string[]): typeof fetch {
  return (async (_u: unknown, init: { body: string }) => {
    bodies.push(init.body);
    const req = JSON.parse(init.body) as { questions: { name: string; type: string }[] };
    return new Response(JSON.stringify({ model: 'gpt-6-luna', answers: req.questions.map(fakeAnswer as never), usage: { input_tokens: 1000 } }), { status: 200 });
  }) as unknown as typeof fetch;
}

/** Strip run-dependent fields (latency, cost) so the decision hash only reflects the picks. */
export function stableDecision(d: SequenceDecision): unknown {
  const raw = d.raw as { calls?: { latencyMs: number }[] } | undefined;
  return { ...d, latencyMs: 0, raw: raw ? { ...raw, calls: (raw.calls ?? []).map((c) => ({ ...c, latencyMs: 0 })) } : raw };
}

export const GOLDEN_IDS = ['bandai_bye_normal', 'bandai_bow_tired', 'cmu_143_18_sit_getup', 'cmu_113_23_stretch_yawn', 'bandai_walk_sad', 'bandai_kick_normal', 'cmu_113_03_curtsey'];

/** Hashes of every request body and of the decision, per fixture plan, for the given provider options. */
export async function flatHashes(opts: ConstructorParameters<typeof HumanoidDecisionsProvider>[0] = {}): Promise<Record<string, { requests: string[]; decision: string }>> {
  const entries = JSON.parse(readFileSync('data/quality/decisions-script.json', 'utf8')).entries as Record<string, { decision: SequenceDecision }>;
  const out: Record<string, { requests: string[]; decision: string }> = {};
  for (const id of GOLDEN_IDS) {
    const plan = { ...entries[id].decision.plan, seed: 12345 };
    const bodies: string[] = [];
    const d = await new HumanoidDecisionsProvider({ ...opts, call: { apiKey: 'k', fetch: fakeFetch(bodies) }, cacheSize: 0 }).decide(plan, FAKE_POSES);
    out[id] = { requests: bodies.map(h), decision: h(JSON.stringify(stableDecision(d))) };
  }
  return out;
}
