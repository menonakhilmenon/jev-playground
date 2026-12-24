// Pushing a shopping cart, pushing a stroller, walking a dog on a leash (stroll.ts, staged through handtool.ts's run:
// compile.ts handToolSegment, props.ts cartObject / strollerObject / dogObject / strollScenery / strollPose).
// docs/stroll.md. With HUMANOID_CART=0 / HUMANOID_STROLLER=0 / HUMANOID_DOGWALK=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { handToolRunOf } from '../../src/humanoid/handtool.js';
import { STROLL_STAGING, strollOf } from '../../src/humanoid/stroll.js';
import { handToolPart } from '../../src/humanoid/direct/selfcorrect.js';
import { strollMetrics } from '../../scripts/stroll-metrics.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[], seed = 7401): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
  lively: { seed, stance: 'staggered', intensity: 'subtle', headTilt: 'level' },
} as unknown as SequenceDecision);

// (the router's picks in the UI-path runs, out/push/before)
const cart = decision('push a shopping cart', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward' }),
  beat(1, { spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'step_left_forward' }, { root: 'step_forward' } as Partial<BeatDecision>),
], ['reaches forward and takes hold of the cart handle', 'pushes the cart steadily forward']);
const stroller = decision('push a stroller', [
  beat(0, { spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'march' }, { root: 'step_forward' } as Partial<BeatDecision>),
], ['pushes an imaginary stroller forward for four steps']);
const dog = decision('walk a dog on a leash', [
  beat(0, { head: 'look_left', spine: 'lean_forward', left_arm: 'reach_forward' }),
  beat(1, { head: 'look_left', left_arm: 'reach_forward', right_arm: 'swing_back', legs: 'step_left_forward' }, { root: 'step_forward' } as Partial<BeatDecision>),
], ['starts walking with an imaginary leash in the left hand', 'walks about four steps, keeping the leash hand low']);

const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
const m = (d: SequenceDecision) => strollMetrics(clipOf(d), d)!;
const heldOf = (c: HumanoidClip) => (c as { held?: { kind: string; object: string; stroll?: { kind: string } }[] }).held?.find((h) => h.kind === 'stroll');
const fails = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => !r.pass && ((HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) || r.name === 'smoothness' || r.name === 'foot_sliding' || r.name === 'balance')).map((r) => `${r.name}: ${r.detail}`); };

describe('stroll words', () => {
  it('reads the push or the walk', () => {
    for (const p of ['push a shopping cart', 'push a trolley', 'go grocery shopping', 'push a cart down the aisle', 'wheel a shopping trolley']) expect(strollOf(p)?.kind, p).toBe('cart');
    for (const p of ['push a stroller', 'push a pram', 'push a baby stroller', 'walk with a stroller', 'push the buggy']) expect(strollOf(p)?.kind, p).toBe('stroller');
    for (const p of ['walk a dog on a leash', 'walk the dog', 'take the dog for a walk', 'walking my puppy', 'walk your dog in the park']) expect(strollOf(p)?.kind, p).toBe('dog');
    expect(strollOf('walk the dog with the leash in the left hand')?.side).toBe('l');
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['push your luck', 'push the envelope', 'put the cart before the horse', 'upset the apple cart', 'drive a golf cart', 'add to cart', 'the trolley problem', 'buy a stroller', 'go shopping', 'carry groceries', 'push a heavy box',
      'dog tired', 'walk the walk', 'eat a hot dog', 'the dog days of summer', 'leash law', 'walk the dog with a yo-yo', 'downward dog', 'do the dog paddle', 'pet the dog', 'walk forward'])
      expect(strollOf(p), p).toBeUndefined();
  });
  it('switches off per kind', () => {
    const was = { ...STROLL_STAGING };
    try {
      STROLL_STAGING.cart = false; expect(strollOf('push a shopping cart')).toBeUndefined(); expect(strollOf('push a stroller')?.kind).toBe('stroller');
      STROLL_STAGING.stroller = false; expect(strollOf('push a pram')).toBeUndefined(); expect(strollOf('walk the dog')?.kind).toBe('dog');
      STROLL_STAGING.dog = false; expect(strollOf('walk the dog')).toBeUndefined();
      expect(handToolRunOf(dog)).toBeUndefined();
    } finally { Object.assign(STROLL_STAGING, was); }
  });
  it('stages the whole clip; self-correct keeps every part', () => {
    expect(handToolRunOf(cart)?.beats.map((b) => b.beatIndex)).toEqual([0, 1]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(handToolPart(dog, 1, p)).toBe(true);
  });
});

describe('a shopping cart', () => {
  it('both hands on the bar, the cart rigid at the hands, 8 m at ~1.1 m/s with a lean, a turn, an item off the shelf into the basket', () => {
    expect(heldOf(clipOf(cart))?.stroll?.kind).toBe('cart');
    const r = m(cart);
    expect(r.travel).toBeGreaterThan(7);
    expect(r.travel).toBeLessThan(15);
    expect(r.speed).toBeGreaterThan(0.95);
    expect(r.speed).toBeLessThan(1.3);
    expect(r.lean).toBeGreaterThan(4);
    expect(r.hand).toBeLessThan(1);
    expect(r.handMax).toBeLessThan(2);
    expect(r.rigid).toBeLessThan(2);
    expect(r.yaw).toBeGreaterThan(20);
    expect(r.item).toBe('yes');
    expect(fails(cart)).toEqual([]);
  });
});

describe('a stroller', () => {
  it('a calmer walk with both hands on the handle, a peek under the canopy, a kerb tip', () => {
    expect(heldOf(clipOf(stroller))?.stroll?.kind).toBe('stroller');
    const r = m(stroller);
    expect(r.travel).toBeGreaterThan(6);
    expect(r.speed).toBeGreaterThan(0.9);
    expect(r.speed).toBeLessThan(1.2);
    expect(r.hand).toBeLessThan(1);
    expect(r.rigid).toBeLessThan(2);
    expect(r.canopy).toBeGreaterThan(20);
    expect(r.tip).toBeGreaterThan(5);
    expect(fails(stroller)).toEqual([]);
  });
});

describe('a dog on a leash', () => {
  it('a trotting dog on a sagging leash that goes taut at the pull, a sniff, a pat on the head at the end', () => {
    expect(heldOf(clipOf(dog))?.stroll?.kind).toBe('dog');
    const r = m(dog);
    expect(r.travel).toBeGreaterThan(5);
    expect(r.dogT).toBeGreaterThan(4);
    expect(r.taut).toBeGreaterThanOrEqual(1);
    expect(r.slack).toBeGreaterThan(0.3);
    expect(r.slide).toBeLessThan(4);
    expect(r.sniff).toBeGreaterThan(1);
    expect(r.pat).toBeLessThan(5);
    expect(fails(dog)).toEqual([]);
  });
});
