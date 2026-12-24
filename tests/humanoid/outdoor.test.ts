// Opening an umbrella in the rain, flying a kite, building a snowman, texting while walking (outdoor.ts, staged through
// handtool.ts's run: compile.ts handToolSegment, props.ts strollObject / strollPose -> outdoorprops.ts). docs/outdoor.md.
// With HUMANOID_UMBRELLA=0 / HUMANOID_KITE=0 / HUMANOID_SNOWMAN=0 / HUMANOID_TEXTWALK=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { handToolRunOf } from '../../src/humanoid/handtool.js';
import { handLookOf, textWalkOf } from '../../src/humanoid/handlook.js';
import { OUTDOOR_STAGING, outdoorOf } from '../../src/humanoid/outdoor.js';
import { outdoorMetrics } from '../../scripts/outdoor-metrics.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[], extra: Record<string, unknown> = {}, seed = 8201): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
  lively: { seed, stance: 'staggered', intensity: 'subtle', headTilt: 'level' }, ...extra,
} as unknown as SequenceDecision);

// (the router's picks in the UI-path runs, out/outdoor/before)
const umbrella = decision('open an umbrella in the rain', [
  beat(0, { head: 'look_up', spine: 'lean_back' }),
  beat(1, { left_arm: 'raise_overhead', right_arm: 'raise_overhead' }),
], ['looks up as rain starts', 'mimes opening an umbrella overhead']);
const kite = decision('fly a kite', [
  beat(0, { head: 'look_up', spine: 'lean_back' }),
  beat(1, { head: 'look_up', spine: 'lean_back', left_arm: 'reach_forward', right_arm: 'raise_overhead' }),
], ['looks up, tracking the kite', 'guides the kite with an invisible line']);
const snowman = decision('build a snowman', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'stand_wide' }),
  beat(1, { head: 'look_down', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'stand_wide' }),
  beat(2, { head: 'tilt_left', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward' }),
  beat(3, { head: 'tilt_left', spine: 'lean_forward', left_arm: 'reach_forward' }),
], ['scoops and packs snow into a large base', 'lifts and stacks a smaller snowball on top', 'sets the top snowball and pats it into place', 'steps back to admire the finished snowman']);
// (the server gives "text while walking" a timeline for its "while"; the staging takes the clip anyway)
const textwalk = decision('text while walking', [
  beat(0, { head: 'look_down' }),
  beat(1, { spine: 'slump', right_arm: 'reach_forward' }, { root: 'step_forward' } as Partial<BeatDecision>),
], ['checks the phone and starts walking', 'texts while walking'], { timeline: { version: 4, actions: [] } });

const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
const m = (d: SequenceDecision) => outdoorMetrics(clipOf(d), d)!;
const heldOf = (c: HumanoidClip) => (c as { held?: { kind: string; stroll?: { kind: string } }[] }).held?.find((h) => h.kind === 'stroll');
const fails = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => !r.pass && ((HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) || ['smoothness', 'balance', 'feet_grounded', 'foot_sliding', 'timing'].includes(r.name))).map((r) => `${r.name}: ${r.detail}`); };

describe('outdoor words', () => {
  it('reads the umbrella, the kite, the snowman and texting on the move', () => {
    for (const p of ['open an umbrella in the rain', 'walk with an umbrella', 'hold an umbrella', 'put up your umbrella', 'open a parasol']) expect(outdoorOf(p)?.kind, p).toBe('umbrella');
    expect(outdoorOf('open an umbrella in the rain')?.rain).toBe(true);
    expect(outdoorOf('hold an umbrella')?.rain).toBeUndefined();
    for (const p of ['fly a kite', 'fly a kite in the park', 'flying a kite on the beach', 'go fly a kite', 'launch a kite']) expect(outdoorOf(p)?.kind, p).toBe('kite');
    for (const p of ['build a snowman', 'make a snowman', 'building a snowman in the yard', 'roll a snowman']) expect(outdoorOf(p)?.kind, p).toBe('snowman');
    for (const p of ['text while walking', 'walk while texting', 'texting and walking down the street', 'walk and look at your phone']) expect(outdoorOf(p)?.kind, p).toBe('textwalk');
    expect(outdoorOf('text while walking with one hand')?.one).toBe(true);
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['buy umbrella insurance', 'an umbrella term', 'under the umbrella of the company', 'a cocktail umbrella', 'kite surfing', 'go kitesurfing', 'fly a plane', 'high as a kite',
      'send a snowman emoji', 'sing frosty the snowman', 'the abominable snowman', 'text a friend', 'text your mom', 'walk to the phone', 'walk the dog', 'run while texting', 'walk forward'])
      expect(outdoorOf(p), p).toBeUndefined();
  });
  it('keeps "text a friend" on the standing phone path', () => {
    expect(textWalkOf('text a friend')).toBeUndefined();
    expect(handLookOf('text a friend')?.kind).toBe('phone');
    expect(handToolRunOf(decision('text a friend', [beat(0, { head: 'look_down', right_arm: 'reach_forward' })], ['types a message']))).toBeUndefined();
  });
  it('switches off per kind', () => {
    const was = { ...OUTDOOR_STAGING };
    try {
      OUTDOOR_STAGING.umbrella = false; expect(outdoorOf('hold an umbrella')).toBeUndefined(); expect(outdoorOf('fly a kite')?.kind).toBe('kite');
      OUTDOOR_STAGING.kite = false; expect(outdoorOf('fly a kite')).toBeUndefined();
      OUTDOOR_STAGING.snowman = false; expect(outdoorOf('build a snowman')).toBeUndefined(); expect(handToolRunOf(snowman)).toBeUndefined();
      OUTDOOR_STAGING.textwalk = false; expect(outdoorOf('text while walking')).toBeUndefined();
    } finally { Object.assign(OUTDOOR_STAGING, was); }
  });
});

describe('an umbrella in the rain', () => {
  it('pushed open, held overhead near vertical, walked under with a glance up, rain round it', () => {
    expect(heldOf(clipOf(umbrella))?.stroll?.kind).toBe('umbrella');
    const r = m(umbrella);
    expect(r.open).toBe(1);
    expect(r.tilt).toBeLessThan(15);
    expect(r.fistY).toBeGreaterThan(1.15);
    expect(r.clear).toBeGreaterThan(3);
    expect(r.up).toBeGreaterThan(25);
    expect(r.travel).toBeGreaterThan(3);
    expect(r.rain).toBe('yes');
    expect(r.durS).toBeLessThan(15);
    expect(fails(umbrella)).toEqual([]);
  });
});

describe('a kite', () => {
  it('in the sky on a line from the hands, tugged, stepped back from, looked at', () => {
    expect(heldOf(clipOf(kite))?.stroll?.kind).toBe('kite');
    const r = m(kite);
    expect(r.kiteY).toBeGreaterThan(3);
    expect(r.wristY).toBeGreaterThan(1.3);
    expect(r.look).toBeLessThan(8);
    expect(r.back).toBeGreaterThan(0.5);
    expect(r.tugs).toBeGreaterThanOrEqual(3);
    expect(fails(kite)).toEqual([]);
  });
});

describe('a snowman', () => {
  it('a ball rolled bigger, the middle and head stacked, stick arms and a carrot, an admiring step back', () => {
    expect(heldOf(clipOf(snowman))?.stroll?.kind).toBe('snowman');
    const r = m(snowman);
    expect(r.rolled).toBeGreaterThan(0.9);
    expect(r.r).toBeGreaterThan(25);
    expect(r.palm).toBeLessThan(4);
    expect(r.hipsMin).toBeLessThan(0.65);
    expect([r.stack, r.sticks, r.carrot]).toEqual(['yes', 'yes', 'yes']);
    expect(r.durS).toBeLessThan(15);
    expect(fails(snowman)).toEqual([]);
  });
});

describe('texting while walking', () => {
  it('the phone at the chest in both hands, the head bowed, the thumbs tapping, a walk', () => {
    expect(heldOf(clipOf(textwalk))?.stroll?.kind).toBe('textwalk');
    const r = m(textwalk);
    expect(r.speed).toBeGreaterThan(0.8);
    expect(r.travel).toBeGreaterThan(4);
    expect(r.phoneY).toBeGreaterThan(1);
    expect(r.palm).toBeLessThan(10);
    expect(r.bow).toBeGreaterThan(30);
    expect(r.taps).toBeGreaterThan(10);
    expect(fails(textwalk)).toEqual([]);
  });
});
