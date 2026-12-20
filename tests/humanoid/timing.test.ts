// Timing and idle layer (improvement #2): re-timed compiler constants stay inside the ranges measured on the real
// mocap (docs/quality/timing-study.md), and the idle layer is exact when off, deterministic, and keeps feet planted.
import { describe, expect, it } from 'vitest';
import {
  BEAT_EASING_TO_KEY, CYCLE_REPEATS, CYCLE_TEMPO, HOLD_MS, LEAD_IN_MS, FINAL_SETTLE_MS, MAX_AVG_SPEED, STEP_MS,
  compileClipDetailed, cycleEnvelope, holdMs, transitionMs,
} from '../../src/humanoid/compile.js';
import { DEMO_DECISIONS, makeDecision } from '../../src/humanoid/demo.js';
import { IDLE_STRENGTH, applyIdle } from '../../src/humanoid/idle.js';
import { getPose } from '../../src/humanoid/poses.js';
import { keyEasing, sampleClip, sampleTrace, type LaggedClip } from '../../src/humanoid/sample.js';
import { ANKLE_HEIGHT, fk } from '../../src/humanoid/skeleton.js';
import { recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/index.js';
import { clipSeries } from '../../src/humanoid/quality/series.js';
import { clipFeatures } from '../../src/humanoid/quality/metrics.js';

const DECISIONS = [
  ...Object.values(DEMO_DECISIONS),
  makeDecision('stands still', [{ phrase: 'stands still', hold: 'long' }]),
  makeDecision('waves', [{ phrase: 'waves', right_arm: 'wave', hold: 'long' }]),
  makeDecision('kneels', [{ phrase: 'kneels', legs: 'kneel_left', hold: 'long' }, { phrase: 'stands', legs: 'stand', hold: 'short' }]),
  makeDecision('crouch reach', [{ phrase: 'crouches', legs: 'crouch', spine: 'lean_forward', right_arm: 'reach_forward', hold: 'long' }]),
  makeDecision('one leg', [{ phrase: 'kicks', legs: 'kick_right', hold: 'long' }]),
];

describe('timing constants (measured on real mocap, docs/quality/timing-study.md)', () => {
  it('transitions match real move durations: ~1 s normal, 0.5-0.8 s quick, 1.1-2.5 s slow', () => {
    for (const D of [0.3, 0.5, 0.9]) {
      expect(transitionMs('normal', D)).toBeGreaterThanOrEqual(767); // real p25 of discrete moves 867 ms (-100 for tails)
      expect(transitionMs('normal', D)).toBeLessThanOrEqual(1567); // real p75
      expect(transitionMs('snappy', D)).toBeGreaterThanOrEqual(450);
      expect(transitionMs('snappy', D)).toBeLessThanOrEqual(800);
      expect(transitionMs('slow', D)).toBeGreaterThanOrEqual(1100);
      expect(transitionMs('slow', D)).toBeLessThanOrEqual(2500);
    }
    // Fitts-like: bigger moves take (a little) longer, but never faster than MAX_AVG_SPEED on average
    expect(transitionMs('normal', 0.9)).toBeGreaterThan(transitionMs('normal', 0.3));
    expect(transitionMs('normal', 0.9) / transitionMs('normal', 0.3)).toBeLessThan(1.5); // real: weak amplitude dependence
    expect(MAX_AVG_SPEED).toBeGreaterThanOrEqual(0.9);
    expect(MAX_AVG_SPEED).toBeLessThanOrEqual(1.6); // real 0.6-1.0 m reaches: 0.5-1.45 m/s
    expect(transitionMs('snappy', 2)).toBeGreaterThanOrEqual(2000 / MAX_AVG_SPEED - 1);
    // a root step is half a gait cycle (real full cycles 1.0-1.7 s)
    for (const t of ['snappy', 'normal', 'slow']) {
      expect(STEP_MS[t]).toBeGreaterThanOrEqual(500);
      expect(STEP_MS[t]).toBeLessThanOrEqual(850);
    }
  });

  it('holds, cycles and lead-in/out sit inside the real ranges', () => {
    expect(HOLD_MS.short).toBeGreaterThanOrEqual(330); // real holds p25 330, p50 630, p75 1130 ms
    expect(HOLD_MS.long).toBeLessThanOrEqual(1130);
    expect(HOLD_MS.long).toBeGreaterThan(HOLD_MS.short);
    expect(holdMs('long', 'slow')).toBeGreaterThan(holdMs('long', 'snappy'));
    const wave = getPose('right_arm', 'wave')!.cycle![0].periodMs;
    expect(wave * CYCLE_TEMPO.normal).toBeGreaterThanOrEqual(430); // real wave periods 430-770 ms (normal/quick)
    expect(wave * CYCLE_TEMPO.normal).toBeLessThanOrEqual(770);
    expect(wave * CYCLE_TEMPO.slow).toBeGreaterThanOrEqual(900); // tired/exhausted/old: 930-1530 ms
    const march = getPose('legs', 'march')!.cycle![0].periodMs;
    expect(march).toBeGreaterThanOrEqual(1000); // real march/walk gait cycle 1.1-1.3 s
    expect(march).toBeLessThanOrEqual(1400);
    expect(CYCLE_REPEATS.long).toBeGreaterThanOrEqual(3); // real waves: median 7 cycles, p25 3-4
    expect(CYCLE_REPEATS.long).toBeLessThanOrEqual(9);
    expect(LEAD_IN_MS).toBeLessThanOrEqual(400); // real lead-in p75 270 ms
    expect(FINAL_SETTLE_MS).toBeLessThanOrEqual(600);
  });

  it('cyclic holds are whole periods with a smooth ramp in and out', () => {
    const clip = compileClipDetailed(makeDecision('waves', [{ phrase: 'waves', right_arm: 'wave', hold: 'long' }]), { idle: 0 }).clip;
    const cyc = clip.keys.filter((k) => k.role === 'cycle');
    const period = getPose('right_arm', 'wave')!.cycle![0].periodMs;
    const dur = cyc[cyc.length - 1].tMs - clip.keys[clip.keys.indexOf(cyc[0]) - 1].tMs;
    expect(dur / period).toBeCloseTo(CYCLE_REPEATS.long, 1);
    expect(cycleEnvelope(0, 1000, 300)).toBe(0);
    expect(cycleEnvelope(500, 1000, 300)).toBe(1);
    expect(cycleEnvelope(1000, 1000, 300)).toBe(0);
  });

  it('every beat easing starts and ends at rest (bell-shaped speed)', () => {
    for (const e of Object.values(BEAT_EASING_TO_KEY)) {
      const f = keyEasing(e);
      expect(f(0.001) / 0.001).toBeLessThan(0.1);
      expect((1 - f(0.999)) / 0.001).toBeLessThan(0.1);
    }
  });
});

describe('idle layer', () => {
  it('strength 0 reproduces the idle-free output exactly (no field, same keys, same samples)', () => {
    for (const d of DECISIONS) {
      const off = compileClipDetailed(d, { idle: 0 }).clip;
      const on = compileClipDetailed(d).clip;
      expect(IDLE_STRENGTH).toBeGreaterThan(0);
      expect(off.idle).toBeUndefined();
      // style100 idle (the default) raises the strength on styled prompts only (docs/gait-style.md)
      expect(on.idle?.strength).toBeGreaterThanOrEqual(IDLE_STRENGTH);
      expect(on.keys).toEqual(off.keys); // idle never changes keys or timing
      expect(on.lagMs).toEqual(off.lagMs);
      const zero: LaggedClip = { ...on, idle: { strength: 0, seed: on.idle!.seed } };
      const noField: LaggedClip = { ...on, idle: undefined };
      for (let t = 0; t <= off.durationMs; t += 37) {
        const s0 = sampleClip(off, t);
        expect(sampleClip(zero, t)).toEqual(s0);
        expect(sampleClip(noField, t)).toEqual(s0);
      }
    }
    const s = sampleClip(compileClipDetailed(DECISIONS[0], { idle: 0 }).clip, 500);
    expect(applyIdle(s.joints, s.root, 0, { strength: 0, seed: 1 }, 500)).toEqual({ joints: s.joints, root: s.root });
  });

  it('is deterministic per clip and differs between clips', () => {
    const a = compileClipDetailed(DECISIONS[0]).clip;
    const b = compileClipDetailed(structuredClone(DECISIONS[0])).clip;
    expect(b.idle).toEqual(a.idle);
    expect(sampleClip(b, 1234)).toEqual(sampleClip(a, 1234));
    const c = compileClipDetailed(DECISIONS[1]).clip;
    expect(c.idle!.seed).not.toBe(a.idle!.seed);
  });

  it('keeps planted feet in place (no sliding) and on the floor', () => {
    for (const d of DECISIONS) {
      const off = compileClipDetailed(d, { idle: 0 }).clip;
      const on = compileClipDetailed(d).clip;
      for (let t = 0; t <= off.durationMs; t += 20) {
        const a = sampleClip(off, t), b = sampleClip(on, t);
        const wa = fk(a.joints, a.root), wb = fk(b.joints, b.root);
        for (const j of ['l_ankle', 'r_ankle'] as const) {
          if (wa[j][1] > ANKLE_HEIGHT + 0.02) continue; // not planted
          expect(Math.hypot(wa[j][0] - wb[j][0], wa[j][2] - wb[j][2]), `${d.prompt} @${t} ${j}`).toBeLessThan(0.002); // 2 mm (check tolerance: 5 cm)
          expect(Math.abs(wa[j][1] - wb[j][1]), `${d.prompt} @${t} ${j} height`).toBeLessThan(0.015); // re-grounding; feet_grounded tolerance 3 cm
        }
      }
    }
  });

  it('does not change any Tier 1 verdict except never hiding a dead beat', () => {
    for (const d of DECISIONS) {
      const verdicts = (clip: ReturnType<typeof compileClipDetailed>['clip']) =>
        Object.fromEntries(runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d).map((c) => [c.name, c.pass]));
      expect(verdicts(compileClipDetailed(d).clip), d.prompt).toEqual(verdicts(compileClipDetailed(d, { idle: 0 }).clip));
    }
  });

  it('a standing hold is not a frozen statue, but stays subtle', () => {
    const still = DECISIONS.find((d) => d.prompt === 'stands still')!;
    const off = clipFeatures(clipSeries(compileClipDetailed(still, { idle: 0 }).clip));
    const on = clipFeatures(clipSeries(compileClipDetailed(still).clip));
    expect(off.frozenFrac).toBe(1);
    expect(on.frozenFrac).toBeGreaterThan(0.02); // real "standing still" mocap: 0.35; eval-set mean (all prompts) 0.15
    expect(on.frozenFrac).toBeLessThan(0.7);
    expect(on.meanSpeed).toBeLessThan(0.1); // m/s: subtle
  });
});
