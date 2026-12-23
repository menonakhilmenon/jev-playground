// Clapping (clap.ts, compile.ts clapSegment, selfcorrect.ts clapPart). docs/clap.md.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { CLAP_STAGING, clapCountOf, clapOf, clapRunOf } from '../../src/humanoid/clap.js';
import { clapPart } from '../../src/humanoid/direct/selfcorrect.js';
import { clapMetrics } from '../../scripts/clap-metrics.js';
import type { BeatDecision, BodyPart, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);
const clapArms = { left_arm: 'clap', right_arm: 'clap' };

// the router's picks in the audits (2801-2803, 3301-3306): clap arms with lean_forward / look_down, or proud_chest + nod
const excited = decision('clap excitedly', [
  beat(0, { ...clapArms, head: 'look_down', spine: 'lean_forward' }, { tempo: 'snappy', timing: { moveMs: 600, holdMs: 300 } }),
  beat(1, { ...clapArms, head: 'nod' }, { tempo: 'snappy', hold: 'long', timing: { moveMs: 600, holdMs: 2400 } }),
], ['brings the hands together to start clapping', 'claps excitedly four times']);
const three = decision('clap three times', [
  beat(0, { ...clapArms }, { timing: { moveMs: 700, holdMs: 1200 } }),
  beat(1, {}, { timing: { moveMs: 700, holdMs: 300 } }),
], ['claps the hands three times', 'lowers the hands to the sides']);
const slow = decision('a slow sarcastic clap', [beat(0, { ...clapArms, head: 'tilt_left' }, { tempo: 'slow', hold: 'long', timing: { moveMs: 900, holdMs: 3000 } })], ['claps slowly, unimpressed']);
const golf = decision('polite golf clap', [beat(0, { ...clapArms }, { timing: { moveMs: 700, holdMs: 1500 } })], ['gives a polite golf clap']);
const over = decision('clap your hands above your head', [beat(0, { ...clapArms, spine: 'proud_chest', head: 'look_up' }, { timing: { moveMs: 700, holdMs: 1800 } })], ['raises the hands and claps above the head']);

const old = <T>(f: () => T): T => { CLAP_STAGING.on = false; try { return f(); } finally { CLAP_STAGING.on = true; } };

describe('clap words', () => {
  it('names the style and the count', () => {
    expect(clapOf('clap excitedly')?.style).toBe('excited');
    expect(clapOf('applaud enthusiastically')?.style).toBe('excited');
    expect(clapOf('a slow sarcastic clap')?.style).toBe('slow');
    expect(clapOf('polite golf clap')?.style).toBe('golf');
    expect(clapOf('clap your hands above your head')?.style).toBe('overhead');
    expect(clapOf('clap three times')).toEqual({ style: 'normal', count: 3 });
    expect(clapCountOf('claps excitedly four times')).toBe(4);
    expect(clapCountOf('clap your hands twice')).toBe(2);
    expect(clapCountOf('clap once')).toBe(1);
    expect(clapCountOf('two quick claps')).toBe(2);
    expect(clapCountOf('a slow sarcastic clap')).toBeUndefined();
    for (const p of ['wave', 'cheer', 'do the YMCA dance', 'look at your hands']) expect(clapOf(p)).toBeUndefined();
  });

  it('the run: clapping beats on the spot and the lowering after them; another move ends it', () => {
    expect(clapRunOf(three)?.beats.map((b) => b.role)).toEqual(['clap', 'drop']);
    const jump = decision('clap then jump', [beat(0, clapArms), beat(1, { legs: 'jump' })], ['claps twice', 'jumps up']);
    expect(clapRunOf(jump)?.beats.map((b) => b.beatIndex)).toEqual([0]);
    expect(old(() => clapRunOf(excited))).toBeUndefined();
  });
});

describe('clap staging', () => {
  it('"clap excitedly": fast real claps at upper-chest height, the trunk up, the head up, a knee bounce (the old pose never met)', () => {
    const m = clapMetrics(compileClip(excited));
    expect(m.claps).toBeGreaterThanOrEqual(7);
    expect(m.rate).toBeGreaterThan(3.2);
    expect(m.gap).toBeLessThanOrEqual(1);
    expect(m.open).toBeGreaterThan(15);
    expect(m.hand).toBeGreaterThan(6); // above the chest joint (1.25 m)
    expect(m.hand).toBeLessThan(26); // under the chin
    expect(m.fwd).toBeGreaterThan(28);
    expect(m.trunk).toBeLessThan(0); // not hunched
    expect(m.head).toBeLessThan(2);
    expect(m.bounce).toBeGreaterThan(1.5);
    const o = clapMetrics(old(() => compileClip(excited)));
    expect(o.claps).toBeLessThan(3);
    expect(o.trunk > 5 || o.claps === 0).toBe(true);
  });

  it('"clap three times" claps exactly three times', () => {
    const m = clapMetrics(compileClip(three));
    expect(m.claps).toBe(3);
    expect(m.gap).toBeLessThanOrEqual(1);
  });

  it('slow / golf / overhead claps differ in rate, size and height', () => {
    const s = clapMetrics(compileClip(slow)), g = clapMetrics(compileClip(golf)), h = clapMetrics(compileClip(over));
    expect(s.rate).toBeLessThan(1.3);
    expect(s.open).toBeGreaterThan(40);
    expect(s.bounce).toBeLessThan(0.5);
    expect(g.open).toBeLessThan(12);
    expect(g.hand).toBeLessThan(0);
    expect(g.gap).toBeLessThanOrEqual(2);
    expect(h.hand).toBeGreaterThan(50); // the palms meet above the head (the head top is 0.5 m above the chest joint)
    expect(h.gap).toBeLessThanOrEqual(1);
    expect(h.claps).toBeGreaterThanOrEqual(4);
  });

  it('self-correct keeps every part of the run', () => {
    expect(clapPart(excited, 0, 'spine')).toBe(true);
    expect(clapPart(excited, 1, 'left_arm')).toBe(true);
    expect(clapPart(decision('wave', [beat(0, { right_arm: 'wave' })], ['waves']), 0, 'right_arm')).toBe(false);
  });
});
