// Live end-to-end smoke for the humanoid director: LLM planner -> Decisions API (single call) -> router (LLM escalation).
// Usage: npx tsx scripts/humanoid-direct-smoke.ts ["custom prompt" ...]   (TAU=0.5 by default)
import { existsSync } from 'node:fs';
import {
  CANONICAL_POSE_OPTIONS,
  HumanoidDecisionsProvider,
  HumanoidLlmProvider,
  HumanoidRouter,
  HumanoidRulesProvider,
  LlmPlanner,
  type HumanoidRouterRaw,
} from '../src/humanoid/direct/index.js';
import { BODY_PARTS } from '../src/humanoid/types.js';

if (process.env.OPENAI_API_KEY === undefined && existsSync('.env')) process.loadEnvFile('.env');

const PROMPTS = process.argv.slice(2).length
  ? process.argv.slice(2)
  : [
      'Wave hello with your left hand, then take a bow',
      'A tired office worker stretches, yawns, and slumps into a chair',
      'Look surprised, jump up, then pump your fist',
    ];

async function main() {
  const planner = new LlmPlanner();
  const router = new HumanoidRouter({
    primary: new HumanoidDecisionsProvider(),
    escalation: new HumanoidLlmProvider(),
    fallback: new HumanoidRulesProvider(),
    tau: Number(process.env.TAU ?? 0.5),
  });
  let total = 0;
  for (const prompt of PROMPTS) {
    const plan = await planner.plan(prompt);
    const d = await router.decide(plan, CANONICAL_POSE_OPTIONS);
    const raw = d.raw as HumanoidRouterRaw;
    const cost = (plan.costUsd ?? 0) + (d.costUsd ?? 0);
    total += cost;
    console.log(`\n=== ${JSON.stringify(prompt)}`);
    console.log(`plan: ${plan.beats.length} beats in ${plan.latencyMs.toFixed(0)} ms ($${(plan.costUsd ?? 0).toFixed(5)})`);
    d.beats.forEach((b, i) => {
      const beat = plan.beats.find((x) => x.index === b.beatIndex)!;
      const src = raw.beatSources[i];
      console.log(`  [${b.beatIndex}] ${beat.phrase}${beat.emotion ? ` (${beat.emotion})` : ''}  conf=${b.confidence.toFixed(2)} src=${src}`);
      console.log(`      ${BODY_PARTS.map((p) => `${p}=${b.poses[p]}`).join(' ')}`);
      console.log(`      root=${b.root} tempo=${b.tempo} easing=${b.easing} hold=${b.hold}`);
      const low = Object.entries(raw.primary?.beats[i]?.probabilities ?? {})
        .map(([q, ps]) => [q, [...ps].sort((a, z) => z.probability - a.probability)[0]] as const)
        .filter(([, p]) => p && p.probability < 0.6)
        .map(([q, p]) => `${q}=${p.value}@${p.probability.toFixed(2)}`);
      if (low.length) console.log(`      System 1 low-confidence: ${low.join(', ')}`);
    });
    const primary = raw.primary;
    console.log(
      `decisions: ${primary?.latencyMs.toFixed(0)} ms, ${primary?.inputTokens} input tokens, $${(primary?.costUsd ?? 0).toFixed(6)}; ` +
        `escalated beats [${raw.escalatedBeats.join(',')}]; router total ${d.latencyMs.toFixed(0)} ms $${(d.costUsd ?? 0).toFixed(5)}` +
        (raw.error ? `; error: ${raw.error}` : ''),
    );
  }
  console.log(`\nTotal estimated spend: $${total.toFixed(4)}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
