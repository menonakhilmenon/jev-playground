// In-place leg cycles (legcycle.ts, compile.ts, selfcorrect.ts legCyclePart). docs/legcycle.md.
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { sampleClip } from '../../src/humanoid/sample.js';
import { FOOT_HEEL, FOOT_TOE, fkFull } from '../../src/humanoid/skeleton.js';
import { compileClip } from '../../src/humanoid/compile.js';
import { legCycleKind, legCycleOf } from '../../src/humanoid/legcycle.js';
import { legCyclePart } from '../../src/humanoid/direct/selfcorrect.js';
import { legCycleMetrics } from '../../scripts/legcycle-metrics.js';
import type { BeatDecision, BodyPart, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'long', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules' }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);
const desc = () => undefined;

describe('leg cycle kind', () => {
  it('classifies the beat words on the spot', () => {
    expect(legCycleKind('runs in place', 'march', 'stay')).toBe('run');
    expect(legCycleKind('jogs on the spot', 'stand', 'stay')).toBe('run');
    expect(legCycleKind('marches in place', 'march', 'stay')).toBe('march');
    expect(legCycleKind('stomps the feet alternately', 'march', 'stay')).toBe('stomp');
    expect(legCycleKind('taps the right foot impatiently', 'stand', 'stay')).toBe('tap');
    expect(legCycleKind('taps the foot', 'march', 'stay')).toBe('tap');
    // no cycle: travelling, other legs, nothing named on standing legs
    expect(legCycleKind('runs across the room', 'march', 'step_forward')).toBeUndefined();
    expect(legCycleKind('runs to the door', 'stand', 'stay')).toBeUndefined();
    expect(legCycleKind('kicks', 'kick_right', 'stay')).toBeUndefined();
    expect(legCycleKind('waves hello', 'stand', 'stay')).toBeUndefined();
  });

  it("the prompt's single leg action wins over a rewritten beat on march legs", () => {
    expect(legCycleKind('marches impatiently in place', 'march', 'stay', 'cross arms and tap foot impatiently')).toBe('tap');
    expect(legCycleKind('marches in place', 'march', 'stay', 'march in place then tap your foot')).toBe('march');
  });

  it('drives rest / swing / custom-swing arms, not a gesture; tap side and speed from the words', () => {
    const c = legCycleOf('runs in place', { legs: 'march', left_arm: 'c_x', right_arm: 'hand_on_hip' }, 'stay', 'normal', (_p, n) => (n === 'c_x' ? 'custom: swing the left arm forward and back' : undefined))!;
    expect(c.arms).toEqual(['l']);
    const t = legCycleOf('taps the left foot impatiently', { legs: 'stand' }, 'stay', 'normal', desc)!;
    expect(t.side).toBe('l');
    expect(t.periodMs).toBeLessThan(legCycleOf('taps the foot to the music', { legs: 'stand' }, 'stay', 'normal', desc)!.periodMs);
  });
});

describe('compiled leg cycles', () => {
  it('run in place alternates the knees at ~3 steps/s with an opposite-arm pump and ends on both feet', () => {
    const clip = compileClip(decision('run in place', [beat(0, { legs: 'march', left_arm: 'swing_forward', right_arm: 'swing_back', spine: 'lean_forward' }, { tempo: 'snappy' })], ['runs in place']));
    const m = legCycleMetrics(clip);
    expect(m.lifts).toBeGreaterThanOrEqual(6);
    expect(m.alt).toBe(m.lifts - 1);
    expect(m.cad).toBeGreaterThan(2.5);
    expect(m.cad).toBeLessThan(3.4);
    // old engine: the left knee lifted ~18 cm and held through the settle (endCm 17-18, holdMs >= 1100)
    expect(m.endCm).toBeLessThan(3);
    expect(m.holdMs).toBeLessThan(400);
    expect(m.phase).toBeGreaterThan(0.3);
    expect(m.elbow).toBeGreaterThan(75);
  });

  it('march in place: slower, straighter arms', () => {
    const m = legCycleMetrics(compileClip(decision('march in place', [beat(0, { legs: 'march', left_arm: 'swing_forward', right_arm: 'swing_forward' })], ['marches in place'])));
    expect(m.cad).toBeGreaterThan(1.6);
    expect(m.cad).toBeLessThan(2.2);
    expect(m.elbow).toBeLessThan(45);
    expect(m.endCm).toBeLessThan(3);
  });

  it('a foot tap keeps the heel planted and the knees low (the old march lifted a knee ~18 cm)', () => {
    const clip = compileClip(decision('cross arms and tap foot impatiently', [beat(0, { legs: 'march', left_arm: 'cross_chest', right_arm: 'cross_chest' })], ['taps the right foot impatiently']));
    const m = legCycleMetrics(clip);
    expect(m.lifts).toBe(0);
    expect(m.taps).toBeGreaterThanOrEqual(4);
    expect(m.tapHz).toBeGreaterThan(2);
    expect(m.tapCm).toBeGreaterThan(2.5);
    expect(m.tapCm).toBeLessThan(7);
    expect(m.heelCm).toBeLessThan(0.5);
    // standing legs with tap words tap too (no tap at all before)
    expect(legCycleMetrics(compileClip(decision('tap your foot', [beat(0, { legs: 'stand' })], ['taps the right foot to the music']))).taps).toBeGreaterThanOrEqual(3);
  });
});

describe('one-footed hops', () => {
  const lowY = (fk: ReturnType<typeof fkFull>, s: 'l' | 'r') => Math.min(...[FOOT_HEEL, FOOT_TOE].map((v) => new Vector3(...(v as [number, number, number])).applyQuaternion(fk.rot[`${s}_ankle`]).add(fk.pos[`${s}_ankle`]).y));
  it('classifies hop-on-one-foot words (and a bare "hops" beat from the prompt), not a two-footed jump', () => {
    expect(legCycleKind('hops several times on the left foot', 'jump_tuck', 'hop')).toBe('hop');
    expect(legCycleKind('hops on one foot', 'stand', 'stay')).toBe('hop');
    expect(legCycleKind('hops in place', 'jump_tuck', 'hop', 'hop on one foot')).toBe('hop');
    expect(legCycleKind('hops in place', 'jump_tuck', 'hop')).toBeUndefined();
    expect(legCycleKind('jumps up', 'jump_tuck', 'hop', 'jump')).toBeUndefined();
  });
  it('hops repeatedly on the named foot with the other foot held up (the old engine: one two-footed tuck jump)', () => {
    const clip = compileClip(decision('hop on one foot', [beat(0, { legs: 'jump_tuck' }, { root: 'hop' })], ['hops several times on the left foot']));
    let flights = 0, inAir = false, apex = 0, upR = 0, upL = 0, n = 0;
    for (let t = 0; t <= clip.durationMs; t += 10) {
      const s = sampleClip(clip, t); const fk = fkFull(s.joints, s.root);
      const l = lowY(fk, 'l'), r = lowY(fk, 'r'), both = Math.min(l, r);
      if (both > 0.01) { if (!inAir) flights++; inAir = true; apex = Math.max(apex, both); } else inAir = false;
      if (r > 0.05) upR++; if (l > 0.05) upL++; n++;
    }
    expect(flights).toBeGreaterThanOrEqual(3);
    expect(apex).toBeLessThan(0.12);
    expect(upR / n).toBeGreaterThan(0.4);
    expect(upL / n).toBeLessThan(0.15);
  });
});

describe('self-correct keeps the parts a leg cycle drives', () => {
  it('legs and swing arms of a run in place; not a gesture arm or a beat without a cycle', () => {
    const d = decision('run in place', [beat(0, { legs: 'march', left_arm: 'swing_forward', right_arm: 'wave' })], ['runs in place']);
    expect(legCyclePart(d, 0, 'legs')).toBe(true);
    expect(legCyclePart(d, 0, 'left_arm')).toBe(true);
    expect(legCyclePart(d, 0, 'right_arm')).toBe(false);
    const w = decision('wave', [beat(0, { left_arm: 'rest' })], ['waves']);
    expect(legCyclePart(w, 0, 'left_arm')).toBe(false);
    expect(legCyclePart(w, 0, 'legs')).toBe(false);
  });
});
