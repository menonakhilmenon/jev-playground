// Live smoke test for System 1 (Decisions API) and, optionally, the LLM escalation path.
// Usage: npx tsx scripts/smoke-decide.ts [--llm]
import { DecisionsApiProvider, LlmProvider, RulesProvider, Router } from '../src/decide/index.js';
import { pathToFileURL } from 'node:url';
import type { MotionEvent, RecipeMeta, Scene } from '../src/types.js';

export const SAMPLE_CATALOG: RecipeMeta[] = [
  { name: 'fade_rise', category: 'entrance', description: 'Fade in while rising 8px, ease-out' },
  { name: 'spring_pop', category: 'entrance', description: 'Scale from 0.8 with springy overshoot' },
  { name: 'slide_in', category: 'entrance', description: 'Slide in from the left edge' },
  { name: 'press', category: 'feedback', description: 'Quick scale-down to 0.95 and back, tactile' },
  { name: 'shake', category: 'feedback', description: 'Horizontal shake, signals an error' },
  { name: 'check_pop', category: 'feedback', description: 'Pop with slight overshoot, celebrates success' },
  { name: 'pulse', category: 'emphasis', description: 'Gentle scale pulse to draw attention' },
  { name: 'glow', category: 'emphasis', description: 'Soft brightness glow, no movement' },
  { name: 'wiggle', category: 'emphasis', description: 'Small playful rotational wiggle' },
  { name: 'fade_out', category: 'exit', description: 'Fade to transparent' },
  { name: 'none', category: 'none', description: 'No animation; element stays still' },
];

export const SAMPLE_SCENE: Scene = {
  id: 'checkout',
  width: 1280,
  height: 800,
  tone: 'playful',
  density: 0.3,
  elements: [
    { id: 'title', role: 'heading', box: { x: 80, y: 40, w: 500, h: 48 }, label: 'Checkout' },
    { id: 'summary', role: 'card', box: { x: 80, y: 120, w: 520, h: 360 } },
    { id: 'pay', role: 'button', box: { x: 540, y: 640, w: 200, h: 56 }, label: 'Pay $42', important: true },
  ],
};

async function main() {
  const decisions = new DecisionsApiProvider();
  const events: MotionEvent[] = [
    { id: 'ev-click', sceneId: 'checkout', kind: 'click', targetIds: ['pay'] },
    { id: 'ev-success', sceneId: 'checkout', kind: 'success', targetIds: ['pay'], note: 'user just paid' },
    { id: 'ev-enter', sceneId: 'checkout', kind: 'enter', targetIds: ['title', 'summary', 'pay'] },
  ];
  for (const ev of events) {
    const d = await decisions.decide(SAMPLE_SCENE, ev, SAMPLE_CATALOG);
    const rules = await new RulesProvider().decide(SAMPLE_SCENE, ev, SAMPLE_CATALOG);
    console.log(`\n== ${ev.kind} -> ${ev.targetIds.join(',')}`);
    console.log(`decisions: ${JSON.stringify(d.recipeByElement)} intensity=${d.intensity} stagger=${d.stagger} tooBusy=${d.tooBusy.toFixed(2)} conf=${d.confidence.toFixed(2)} latency=${d.latencyMs.toFixed(0)}ms tokens=${d.inputTokens} cost=$${d.costUsd?.toFixed(7)}`);
    for (const [q, probs] of Object.entries(d.probabilities)) {
      console.log(`  ${q}: ${probs.map((p) => `${p.value}=${p.probability.toFixed(2)}`).join(' ')}`);
    }
    console.log(`rules:     ${JSON.stringify(rules.recipeByElement)} intensity=${rules.intensity} stagger=${rules.stagger}`);
  }
  const again = await decisions.decide(SAMPLE_SCENE, { ...events[0], id: 'ev-click-2' }, SAMPLE_CATALOG);
  console.log(`\ncache repeat: latency=${again.latencyMs.toFixed(2)}ms cacheHit=${(again.raw as any).cacheHit}`);

  if (process.argv.includes('--llm')) {
    const router = new Router({
      primary: new DecisionsApiProvider({ cacheSize: 0 }),
      escalation: new LlmProvider(),
      tau: 1.01, // force escalation to exercise the LLM path
      onDecision: (e) => console.log(`router ctx=${e.ctx} tau=${e.tau} escalated=${e.escalated}${e.error ? ' error=' + e.error : ''}`),
    });
    const d = await router.decide(SAMPLE_SCENE, events[2], SAMPLE_CATALOG);
    console.log(`llm: ${JSON.stringify(d.recipeByElement)} intensity=${d.intensity} stagger=${d.stagger} conf=${d.confidence} total=${d.latencyMs.toFixed(0)}ms cost=$${d.costUsd?.toFixed(6)} (est.)`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
