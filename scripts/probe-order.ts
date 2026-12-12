// Live Day-0 probe: option-order sensitivity, latency distribution, cache effect.
// Usage: npx tsx scripts/probe-order.ts   (~48 live Decisions calls, < $0.01)
import { mkdirSync, writeFileSync } from 'node:fs';
import { buildQuestions, callDecisions, DecisionsApiProvider, DECISIONS_PREAMBLE, stableHash } from '../src/decide/index.js';
import type { DecisionQuestion, DecisionsResult } from '../src/decide/index.js';
import type { MotionEvent, RecipeMeta, Scene } from '../src/types.js';
import { SAMPLE_CATALOG, SAMPLE_SCENE } from './smoke-decide.js';

const SHUFFLES = 5;
const REPEATS = 10; // identical requests: noise baseline + server cache effect
const COLD = 12; // distinct states for cold latency

// Bigger catalog so the choice lists are long enough for order effects to show.
const CATALOG: RecipeMeta[] = [
  ...SAMPLE_CATALOG,
  { name: 'bounce', category: 'feedback', description: 'Small vertical bounce with settle' },
  { name: 'ripple', category: 'feedback', description: 'Ripple spreading from the press point' },
  { name: 'lift', category: 'emphasis', description: 'Raise 2px with soft shadow growth' },
  { name: 'tilt', category: 'emphasis', description: 'Slight 3D tilt toward the cursor' },
  { name: 'shimmer', category: 'emphasis', description: 'Light sweep across the surface' },
  { name: 'scale_in', category: 'entrance', description: 'Scale from 0.95 to 1 with fade' },
  { name: 'slide_down', category: 'entrance', description: 'Slide down from above with fade' },
  { name: 'blur_in', category: 'entrance', description: 'Fade in from a soft blur' },
];

const dashboard: Scene = {
  id: 'dash', width: 1440, height: 900, tone: 'professional', density: 0.75,
  elements: [
    { id: 'kpi', role: 'card', box: { x: 40, y: 120, w: 320, h: 160 }, label: 'Revenue' },
    { id: 'chart', role: 'image', box: { x: 400, y: 120, w: 1000, h: 500 } },
    { id: 'alert', role: 'toast', box: { x: 1100, y: 30, w: 300, h: 64 }, label: 'Sync failed', important: true },
  ],
};
const calmCard: Scene = {
  id: 'reader', width: 390, height: 844, tone: 'calm', density: 0.4,
  elements: [{ id: 'article', role: 'card', box: { x: 16, y: 200, w: 358, h: 240 }, label: 'Morning read' }],
};

const STATES: { label: string; scene: Scene; event: MotionEvent }[] = [
  { label: 'playful checkout click', scene: SAMPLE_SCENE, event: { id: 'p1', sceneId: 'checkout', kind: 'click', targetIds: ['pay'] } },
  { label: 'professional dense dashboard notify', scene: dashboard, event: { id: 'p2', sceneId: 'dash', kind: 'notify', targetIds: ['alert', 'kpi'] } },
  { label: 'calm mobile card hover (ambiguous)', scene: calmCard, event: { id: 'p3', sceneId: 'reader', kind: 'hover', targetIds: ['article'] } },
];

let seed = 12345;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const shuffle = <T>(a: T[]) => {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
};

let liveCalls = 0;
const latencies: { ms: number; kind: string; inputTokens: number; cachedTokens: number }[] = [];
async function live(input: string, questions: DecisionQuestion[], kind: string, cacheKey?: string): Promise<DecisionsResult> {
  liveCalls++;
  const r = await callDecisions({
    input: [{ role: 'developer', content: DECISIONS_PREAMBLE }, { role: 'user', content: input }],
    questions,
    prompt_cache_key: cacheKey,
  });
  latencies.push({ ms: r.latencyMs, kind, inputTokens: r.usage.input_tokens, cachedTokens: r.usage.input_tokens_details?.cached_tokens ?? 0 });
  return r;
}

type Dist = Record<string, number>;
const distOf = (r: DecisionsResult, name: string): Dist | undefined => {
  const a = r.byName[name];
  if (a?.type === 'choice') return Object.fromEntries(a.probabilities.map((p) => [p.value, p.probability]));
  if (a?.type === 'score') return Object.fromEntries(a.probabilities.map((p) => [p.label, p.probability]));
  return undefined;
};
const argmax = (d: Dist) => Object.entries(d).sort((a, b) => b[1] - a[1])[0];
const tv = (a: Dist, b: Dist) => 0.5 * [...new Set([...Object.keys(a), ...Object.keys(b)])].reduce((s, k) => s + Math.abs((a[k] ?? 0) - (b[k] ?? 0)), 0);
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
};
const r3 = (x: number) => Math.round(x * 1000) / 1000;

async function main() {
  const orderResults: any[] = [];
  for (const st of STATES) {
    const qs = buildQuestions(st.scene, st.event, CATALOG);
    const choiceQs = qs.questions.filter((q) => q.type === 'choice').map((q) => q.name);
    const canonical = await live(qs.state, qs.questions, 'order');
    const runs: { order: Record<string, string[]>; result: DecisionsResult }[] = [];
    for (let i = 0; i < SHUFFLES; i++) {
      const order: Record<string, string[]> = {};
      const shuffled = qs.questions.map((q) => {
        if (q.type !== 'choice') return q;
        const choices = shuffle(q.choices);
        order[q.name] = choices.map((c) => c.value);
        return { ...q, choices };
      });
      runs.push({ order, result: await live(qs.state, shuffled, 'order') });
    }
    const perQuestion: any = {};
    for (const name of [...choiceQs, 'intensity']) {
      const base = distOf(canonical, name)!;
      const [baseTop, baseP] = argmax(base);
      const shuf = runs.map((r) => {
        const d = distOf(r.result, name)!;
        const [top, p] = argmax(d);
        return { top, topP: r3(p), baseTopP: r3(d[baseTop] ?? 0), tv: r3(tv(base, d)), firstOption: r.order[name]?.[0] };
      });
      perQuestion[name] = {
        canonical: { top: baseTop, topP: r3(baseP), dist: Object.fromEntries(Object.entries(base).map(([k, v]) => [k, r3(v)])) },
        shuffles: shuf,
        argmaxAgreement: shuf.filter((s) => s.top === baseTop).length / shuf.length,
        maxAbsDeltaCanonicalTopP: r3(Math.max(...shuf.map((s) => Math.abs(s.baseTopP - baseP)))),
        meanTV: r3(shuf.reduce((s, x) => s + x.tv, 0) / shuf.length),
        maxTV: r3(Math.max(...shuf.map((s) => s.tv))),
      };
    }
    orderResults.push({ state: st.label, stateText: qs.state, nChoices: qs.candidates.length, questions: perQuestion });
    console.log(`order: ${st.label}`, Object.fromEntries(Object.entries(perQuestion).map(([k, v]: any) => [k, `agree=${v.argmaxAgreement} maxΔtop=${v.maxAbsDeltaCanonicalTopP} meanTV=${v.meanTV}`])));
  }

  // Identical repeats: noise floor + server-side prompt cache effect.
  const st = STATES[0];
  const qs = buildQuestions(st.scene, st.event, CATALOG);
  const key = `ma1-${stableHash(qs.state, qs.questions).slice(0, 40)}`;
  const repeats: DecisionsResult[] = [];
  for (let i = 0; i < REPEATS; i++) repeats.push(await live(qs.state, qs.questions, 'repeat_same_key', key));
  const repDists = repeats.map((r) => distOf(r, 'recipe__pay')!);
  const repTV = repDists.slice(1).map((d) => tv(repDists[0], d));

  // Cold: distinct states (vary density/note) so nothing is cached.
  for (let i = 0; i < COLD; i++) {
    const scene = { ...STATES[i % 3].scene, density: 0.05 + i * 0.07 };
    const q = buildQuestions(scene, { ...STATES[i % 3].event, note: `probe ${i} ${Date.now()}` }, CATALOG);
    await live(q.state, q.questions, 'cold');
  }

  // Local LRU effect (no extra live calls beyond the first).
  const provider = new DecisionsApiProvider();
  const t1 = await provider.decide(st.scene, st.event, CATALOG);
  liveCalls++;
  latencies.push({ ms: t1.latencyMs, kind: 'provider_miss', inputTokens: t1.inputTokens ?? 0, cachedTokens: 0 });
  const hitMs: number[] = [];
  for (let i = 0; i < 20; i++) hitMs.push((await provider.decide(st.scene, { ...st.event, id: `h${i}` }, CATALOG)).latencyMs);

  const summarize = (kind?: string) => {
    const xs = latencies.filter((l) => !kind || l.kind === kind).map((l) => l.ms);
    return { n: xs.length, p50: Math.round(pct(xs, 50)), p95: Math.round(pct(xs, 95)), min: Math.round(Math.min(...xs)), max: Math.round(Math.max(...xs)) };
  };
  const latency = {
    all: summarize(),
    order: summarize('order'),
    cold: summarize('cold'),
    repeatSameKey: summarize('repeat_same_key'),
    repeatCachedTokens: repeats.map((r) => r.usage.input_tokens_details?.cached_tokens ?? 0),
    repeatInputTokens: repeats[0].usage.input_tokens,
    localLruHitMs: { p50: r3(pct(hitMs, 50)), p95: r3(pct(hitMs, 95)) },
  };
  const totalTokens = latencies.reduce((s, l) => s + l.inputTokens, 0);
  const out = {
    ts: new Date().toISOString(),
    model: repeats[0].model,
    liveCalls,
    totalInputTokens: totalTokens,
    estCostUsd: (totalTokens * 0.1) / 1e6,
    order: orderResults,
    noiseFloor: { identicalRepeats: REPEATS, recipeTVvsFirst: repTV.map(r3), argmaxStable: repDists.every((d) => argmax(d)[0] === argmax(repDists[0])[0]) },
    latency,
    rawLatencies: latencies.map((l) => ({ ...l, ms: Math.round(l.ms) })),
  };
  mkdirSync('out', { recursive: true });
  writeFileSync('out/probe-order.json', JSON.stringify(out, null, 2));

  const lines: string[] = [
    `# Decisions API probe (${out.ts})`,
    '',
    `Model \`${out.model}\`, ${liveCalls} live calls, ${totalTokens} input tokens (~$${out.estCostUsd.toFixed(5)} at $0.10/1M).`,
    '',
    '## Option-order sensitivity',
    `Each state: canonical order once, then ${SHUFFLES} random shuffles of every choice question. TV = total-variation distance to the canonical distribution.`,
    '',
    '| State | Question | #opts | Canonical top (p) | Argmax agreement | Max Δ p(canonical top) | Mean TV | Max TV |',
    '|---|---|---|---|---|---|---|---|',
  ];
  for (const o of orderResults) {
    for (const [name, v] of Object.entries<any>(o.questions)) {
      const n = name === 'intensity' ? 3 : name === 'stagger' ? 3 : o.nChoices;
      lines.push(`| ${o.state} | ${name} | ${n} | ${v.canonical.top} (${v.canonical.topP}) | ${v.argmaxAgreement * 100}% | ${v.maxAbsDeltaCanonicalTopP} | ${v.meanTV} | ${v.maxTV} |`);
    }
  }
  lines.push(
    '',
    `Noise floor (${REPEATS} identical requests): recipe TV vs first = [${out.noiseFloor.recipeTVvsFirst.join(', ')}], argmax stable: ${out.noiseFloor.argmaxStable}.`,
    '',
    '## Latency (client-side wall time, ms)',
    '',
    '| Set | n | P50 | P95 | min | max |',
    '|---|---|---|---|---|---|',
    ...(['all', 'order', 'cold', 'repeatSameKey'] as const).map((k) => {
      const s = (latency as any)[k];
      return `| ${k} | ${s.n} | ${s.p50} | ${s.p95} | ${s.min} | ${s.max} |`;
    }),
    '',
    `Server prompt cache on identical repeats with same prompt_cache_key: cached_tokens = [${latency.repeatCachedTokens.join(', ')}] of ${latency.repeatInputTokens} input tokens.`,
    `Local LRU hit: P50 ${latency.localLruHitMs.p50} ms, P95 ${latency.localLruHitMs.p95} ms.`,
  );
  writeFileSync('out/probe-order.md', lines.join('\n') + '\n');
  console.log(lines.join('\n'));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
