// Fishing and archery (fishbow.ts, compile.ts fishBowSegment, props.ts ROD_HAND / BOW_HAND / fishBowPropPose,
// selfcorrect.ts fishBowPart). docs/fishbow.md. With HUMANOID_FISH=0 / HUMANOID_ARCHERY=0 the staging is off and the
// staged tests fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { FISHBOW_STAGING, fishBowOf, fishBowRunOf } from '../../src/humanoid/fishbow.js';
import { fishBowPart } from '../../src/humanoid/direct/selfcorrect.js';
import { fishBowMetrics } from '../../scripts/fishbow-metrics.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[], seed = 5701): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
  lively: { seed, stance: 'square', intensity: 'subtle', headTilt: 'level' },
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/fisharch/before, seed 5701)
const fishBeats = [
  beat(0, { spine: 'lean_forward', left_arm: 'cross_chest', right_arm: 'point_forward' }, { tempo: 'slow', hand: 'right' } as Partial<BeatDecision>),
  beat(1, { left_arm: 'cross_chest', right_arm: 'point_forward' }),
  beat(2, { spine: 'lean_back', left_arm: 'cross_chest', right_arm: 'reach_forward' }),
];
const fishActs = ['casts the fishing rod forward', 'waits, holding the imaginary rod steady', 'reels in with a small tug'];
const fish = decision('fish with a rod', fishBeats, fishActs);
const fish2 = decision('go fishing', fishBeats, fishActs, 5703);
const bowBeats = [
  beat(0, { head: 'look_left', spine: 'twist_left', left_arm: 'point_forward', right_arm: 'cross_chest', legs: 'stand_wide' }),
  beat(1, { head: 'look_left', left_arm: 'point_forward', right_arm: 'reach_back', legs: 'stand_wide' }),
];
const bowActs = ["sets a steady archer's stance and aims", 'draws the imaginary bowstring, then releases the arrow'];
const bow = decision('shoot a bow and arrow', bowBeats, bowActs);
const bow2 = decision('shoot an arrow', bowBeats, bowActs, 5704);

const clips = new Map<string, HumanoidClip>();
const key = (d: SequenceDecision) => `${d.prompt}#${(d as { lively?: { seed: number } }).lively?.seed}`;
const clipOf = (d: SequenceDecision) => { if (!clips.has(key(d))) clips.set(key(d), compileClip(d)); return clips.get(key(d))!; };
const heldOf = (c: HumanoidClip) => (c as { held?: { object: string; side: string }[] }).held ?? [];
const seatOf = (c: HumanoidClip) => (c as { seats?: { kind: string }[] }).seats?.[0];
const hardFails = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => !r.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name)).map((r) => `${r.name}: ${r.detail}`); };
const smooth = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).find((r) => r.name === 'smoothness'); };

describe('fishbow words', () => {
  it('reads fishing and archery', () => {
    for (const p of ['fish with a rod', 'go fishing', 'cast a fishing line', 'reel in a fish', 'catch a fish', 'fly fishing']) expect(fishBowOf(p)?.kind, p).toBe('fish');
    for (const p of ['shoot a bow and arrow', 'shoot an arrow', 'draw a bow', 'draw a recurve bow', 'shoot a longbow', 'aim a bow at the target', 'archery']) expect(fishBowOf(p)?.kind, p).toBe('archery');
    expect(fishBowOf('shoot an arrow with your left hand')).toMatchObject({ kind: 'archery', side: 'l' });
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['fishing for compliments', 'fish out of water', 'a fishy story', 'bow to the audience', 'take a bow', 'bow tie', 'violin bow', 'play the cello with a bow', 'Cupid', 'do the cupid shuffle', 'bow your head', 'draw a picture', 'swim like a fish', 'eat fish', 'arrow keys', 'shoot a basketball'])
      expect(fishBowOf(p), p).toBeUndefined();
  });
});

describe('fishbow runs', () => {
  it('stage the whole clip; self-correct keeps every part; each off switch turns its kind off', () => {
    expect(fishBowRunOf(fish)?.beats.map((b) => b.beatIndex)).toEqual([0, 1, 2]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(fishBowPart(bow, 1, p)).toBe(true);
    const was = { ...FISHBOW_STAGING };
    FISHBOW_STAGING.fish = false;
    try { expect(fishBowRunOf(fish)).toBeUndefined(); expect(fishBowRunOf(bow)).toBeDefined(); } finally { Object.assign(FISHBOW_STAGING, was); }
    FISHBOW_STAGING.archery = false;
    try { expect(fishBowRunOf(bow)).toBeUndefined(); expect(fishBowRunOf(fish)).toBeDefined(); } finally { Object.assign(FISHBOW_STAGING, was); }
  });
});

describe('fishing', () => {
  it('a rod with a reel at a pond: an overhead cast from 1 to 10 o\'clock, the lure out on the water, a bite, the hook set, reeled in', () => {
    for (const d of [fish, fish2]) {
      const c = clipOf(d);
      expect(seatOf(c)?.kind).toBe('pond');
      expect(heldOf(c).find((h) => h.object === 'rod')?.side).toBe('r');
      const m = fishBowMetrics(c, d)!;
      expect(m.grip).toBeLessThan(1.5);
      expect(m.gripP90).toBeLessThan(3);
      expect(m.back).toBeGreaterThanOrEqual(0.5);
      expect(m.back).toBeLessThanOrEqual(1.8);
      expect(m.fwd).toBeGreaterThanOrEqual(9.3);
      expect(m.fwd).toBeLessThanOrEqual(10.5);
      expect(m.flight).toBeGreaterThanOrEqual(8);
      expect(m.circles).toBeGreaterThanOrEqual(3);
      expect(hardFails(d)).toEqual([]);
      expect(smooth(d)?.pass, smooth(d)?.detail).toBe(true);
    }
  });
});

describe('archery', () => {
  it('a recurve bow, side-on to a target: drawn to the chin with the elbow high and in line, held, released; 2-3 arrows into the target', () => {
    for (const d of [bow, bow2]) {
      const c = clipOf(d);
      expect(seatOf(c)?.kind).toBe('archery_target');
      expect(heldOf(c).find((h) => h.object === 'bow')?.side).toBe('l');
      const m = fishBowMetrics(c, d)!;
      expect(m.draw).toBeGreaterThanOrEqual(64);
      expect(m.draw).toBeLessThanOrEqual(76);
      expect(m.anchor).toBeLessThan(1.5);
      expect(m.elbow).toBeLessThan(35);
      expect(m.elevC).toBeGreaterThan(5);
      expect(m.arrows).toBeGreaterThanOrEqual(2);
      expect(m.arrows).toBeLessThanOrEqual(3);
      expect(m.hits).toBe(m.arrows);
      expect(hardFails(d)).toEqual([]);
      expect(smooth(d)?.pass, smooth(d)?.detail).toBe(true);
    }
  });
});
