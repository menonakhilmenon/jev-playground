// One-foot hops, skipping, hopscotch, balancing on one leg (hop.ts, compile.ts hopSegment, selfcorrect.ts hopPart,
// judge/checks.ts clip.hop). docs/hop.md. With HUMANOID_HOP=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { HOP_STAGING, hopOf, hopRunOf } from '../../src/humanoid/hop.js';
import { hopPart } from '../../src/humanoid/direct/selfcorrect.js';
import { hopMetrics } from '../../scripts/hop-metrics.js';
import { recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/index.js';
import { sampleClip, sampleTrace } from '../../src/humanoid/sample.js';
import { fkFull } from '../../src/humanoid/skeleton.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[], _seed = 4201): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/hop/before, seed 4201)
const hop1 = decision('hop on one foot', [beat(0, { left_arm: 'hand_on_hip', legs: 'jump_tuck' }, { root: 'hop', timing: { moveMs: 800, holdMs: 2400 } })], ['hops on the right foot three times']);
const left = decision('hop on your left foot', [beat(0, { spine: 'lean_forward', left_arm: 'arm_out_side', right_arm: 'arm_out_side', legs: 'jump_tuck' }, { root: 'hop', timing: { moveMs: 900, holdMs: 2600 } })], ['hops once on the left foot'], 4202);
const fwd = decision('hop forward on one leg', [beat(0, { spine: 'lean_forward', left_arm: 'point_forward', right_arm: 'swing_back', legs: 'kick_right' }, { root: 'step_forward', timing: { moveMs: 900, holdMs: 1400 } })], ['hops forward once on the right leg']);
const three = decision('hop three times on your right foot', [beat(0, { left_arm: 'arm_out_side', right_arm: 'hand_on_hip', legs: 'jump_tuck' }, { root: 'hop', timing: { moveMs: 1200, holdMs: 3800 } })], ['hops three times on the right foot']);
const skip = decision('skip happily', [beat(0, { head: 'tilt_right', left_arm: 'swing_forward', right_arm: 'swing_back', legs: 'march' }, { timing: { moveMs: 900, holdMs: 3200 } })], ['starts a happy skipping rhythm in place'], 4204);
const scotch = decision('play hopscotch', [
  beat(0, { head: 'look_down', spine: 'lean_forward' }, { timing: { moveMs: 900, holdMs: 900 } }),
  beat(1, { head: 'look_down', spine: 'lean_forward', left_arm: 'arm_out_side', right_arm: 'arm_out_side', legs: 'jump_tuck' }, { root: 'hop', timing: { moveMs: 2400, holdMs: 3000 } }),
], ['looks down and lines up an imaginary hopscotch grid', 'hops through an imaginary hopscotch pattern']);
const balance = decision('balance on one leg', [
  beat(0, { left_arm: 'arm_out_side' }, { timing: { moveMs: 900, holdMs: 400 } }),
  beat(1, { head: 'tilt_left', left_arm: 'arm_out_side', right_arm: 'arm_out_side', legs: 'kick_right' }, { timing: { moveMs: 900, holdMs: 2600 } }),
], ['steadies before lifting one leg', 'lifts the right leg and balances on the left']);

/** Runs f with the staging off (restoring whatever it was: under HUMANOID_HOP=0 it stays off). */
const old = <T>(f: () => T): T => { const was = HOP_STAGING.on; HOP_STAGING.on = false; try { return f(); } finally { HOP_STAGING.on = was; } };
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
const m = (d: SequenceDecision) => hopMetrics(clipOf(d), d);
const fails = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => !r.pass).map((r) => `${r.name}: ${r.detail}`); };

describe('hop words', () => {
  it('names the move, the foot, the count and the travel', () => {
    expect(hopOf('hop on one foot')).toEqual({ kind: 'hop', forward: false });
    expect(hopOf('hop on your left foot')).toEqual({ kind: 'hop', forward: false, side: 'l' });
    expect(hopOf('hop forward on one leg')).toEqual({ kind: 'hop', forward: true });
    expect(hopOf('hop three times on your right foot')).toEqual({ kind: 'hop', forward: false, side: 'r', count: 3 });
    expect(hopOf('hop twice on the left leg')?.count).toBe(2);
    expect(hopOf('one-legged hops')?.kind).toBe('hop');
    expect(hopOf('skip happily')).toEqual({ kind: 'skip', forward: true });
    expect(hopOf('skips along the path')?.kind).toBe('skip');
    expect(hopOf('skip in place')).toEqual({ kind: 'skip', forward: false });
    expect(hopOf('play hopscotch')?.kind).toBe('hopscotch');
    expect(hopOf('balance on one leg')?.kind).toBe('balance');
    expect(hopOf('stand on your left foot')).toEqual({ kind: 'balance', forward: false, side: 'l' });
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['hop in the car', 'hip hop dance', 'do a hip hop dance', 'hop on the bus', 'hop up and down', 'skip breakfast', 'skip to the end', 'skip the intro', 'skip class', 'skip rope', 'skipping rope', 'he skips a beat', 'balance a book on your head', 'jump rope', 'walk forward'])
      expect(hopOf(p), p).toBeUndefined();
  });
});

describe('hop runs', () => {
  it('stage the whole clip; self-correct keeps every part', () => {
    expect(hopRunOf(hop1)?.beats.map((b) => b.beatIndex)).toEqual([0]);
    expect(hopRunOf(scotch)?.beats.map((b) => b.beatIndex)).toEqual([0, 1]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(hopPart(balance, 1, p)).toBe(true);
    expect(hopRunOf(decision('walk forward', [beat(0, {}, { root: 'step_forward' })], ['walks forward']))).toBeUndefined();
    expect(old(() => hopRunOf(hop1))).toBeUndefined();
  });
});

describe('one-foot hops', () => {
  it('are airborne on one foot, the free foot tucked, ~2 a second, and pass the judge', () => {
    for (const d of [hop1, left]) {
      const r = m(d);
      expect(r.hops, d.prompt).toBeGreaterThanOrEqual(5);
      expect(r.flight).toBeGreaterThanOrEqual(140);
      expect(r.flight).toBeLessThanOrEqual(250);
      expect(r.free).toBeGreaterThan(25);
      expect(r.knee).toBeGreaterThan(75);
      expect(r.knee).toBeLessThan(110);
      expect(r.rate).toBeGreaterThan(1.8);
      expect(r.rate).toBeLessThan(2.4);
      expect(r.travel).toBeLessThan(0.1);
      expect(r.alt).toBe(0);
      expect(fails(d)).toEqual([]);
    }
  });
  it('hop on the named foot', () => {
    const c = clipOf(left) as HumanoidClip & { hop?: { kind: string; air: [number, number][] }[] };
    expect(c.hop?.[0].kind).toBe('hop');
    // in the middle of a flight the right (free) foot is the higher one
    const [a, b] = c.hop![0].air[2];
    const s = sampleClip(c, (a + b) / 2);
    const f = fkFull(s.joints, s.root);
    expect(f.pos.r_ankle.y).toBeGreaterThan(f.pos.l_ankle.y + 0.15);
  });
  it('do the count the words name', () => {
    expect(m(three).count).toBe('3/3');
    expect(fails(three)).toEqual([]);
  });
  it('travel forward when asked', () => {
    const r = m(fwd);
    expect(r.hops).toBeGreaterThanOrEqual(5);
    expect(r.travel).toBeGreaterThan(1.8);
    expect(fails(fwd)).toEqual([]);
  });
  it('were a stand on one leg with tiny flights before (HUMANOID_HOP=0)', () => {
    const c = old(() => compileClip(hop1));
    const r = hopMetrics(c, hop1);
    expect(r.flight).toBeLessThan(m(hop1).flight);
    expect(old(() => hopMetrics(compileClip(fwd), fwd)).hops).toBe(0);
  });
});

describe('skipping, hopscotch, balance', () => {
  it('skip: step-hops on alternating feet, travelling', () => {
    const r = m(skip);
    expect(r.hops).toBeGreaterThanOrEqual(6);
    expect(r.alt).toBe(1);
    expect(r.travel).toBeGreaterThan(2.5);
    expect(fails(skip)).toEqual([]);
    expect(old(() => hopMetrics(compileClip(skip), skip)).hops).toBe(0);
  });
  it('hopscotch: single hops and two-foot landings on a chalk grid', () => {
    const c = clipOf(scotch) as HumanoidClip & { seats?: { kind: string }[] };
    expect(c.seats?.map((s) => s.kind)).toContain('hopscotch');
    const r = m(scotch);
    expect(r.hops).toBeGreaterThanOrEqual(4);
    expect(r.air2).toBeGreaterThanOrEqual(4);
    expect(fails(scotch)).toEqual([]);
  });
  it('balance: a held one-leg stance with small corrections, balance-checked', () => {
    const r = m(balance);
    expect(r.hops).toBe(0);
    expect(r.one).toBeGreaterThan(3);
    expect(r.sway).toBeGreaterThan(0.2);
    expect(r.sway).toBeLessThan(2.5);
    expect(fails(balance)).toEqual([]);
    const c = clipOf(balance) as HumanoidClip & { hop?: { dyn: boolean }[] };
    expect(c.hop?.[0].dyn).toBe(false);
  });
});
