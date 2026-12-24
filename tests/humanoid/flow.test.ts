// A moonwalk, a tai chi form and a pre-run stretch routine (flow.ts, compile.ts flowSegment, checks.ts hopAt / flowSlide
// clip.flow, selfcorrect.ts flowPart). docs/flow.md.
// With HUMANOID_MOONWALK=0 / HUMANOID_TAICHI=0 / HUMANOID_STRETCH=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { MOONWALK_STAGING, STRETCH_STAGING, TAICHI_STAGING, flowOf, flowRunOf, type ClipFlow } from '../../src/humanoid/flow.js';
import { flowPart } from '../../src/humanoid/direct/selfcorrect.js';
import { flowMetrics } from '../../scripts/flow-metrics.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/mtcs/before, seed 6101)
const t = (moveMs: number, holdMs: number) => ({ timing: { moveMs, holdMs } });
const moon = decision('do the moonwalk', [
  beat(0, { spine: 'lean_forward', left_arm: 'swing_back', right_arm: 'swing_forward', legs: 'tiptoe' }, t(600, 450)),
  beat(1, { spine: 'lean_forward', left_arm: 'swing_forward', right_arm: 'swing_back', legs: 'tiptoe' }, t(900, 450)),
], ['sets the left-heel-raised moonwalk stance', 'slides the flat right foot backward past the left']);
const taichi = decision('do tai chi', [
  beat(0, { legs: 'stand_wide' }, t(800, 400)),
  beat(1, { head: 'look_left', spine: 'twist_left', left_arm: 'arm_out_side', right_arm: 'reach_forward', legs: 'crouch' }, t(2000, 600)),
  beat(2, {}, t(1700, 1000)),
], ['settles into a grounded stance', 'flows through a slow tai chi movement, arms circling forward and apart', 'reverses the flowing arm pattern and settles upright']);
const stretch = decision('stretch before running', [
  beat(0, { spine: 'proud_chest', left_arm: 'raise_overhead', right_arm: 'raise_overhead' }, t(1000, 500)),
  beat(1, { spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward', legs: 'step_right_forward' }, t(900, 400)),
], ['stretches both arms overhead', 'runs forward about four steps']);

/** Runs f with the staging off (restoring whatever it was). */
const old = <T>(f: () => T): T => {
  const was = [MOONWALK_STAGING.on, TAICHI_STAGING.on, STRETCH_STAGING.on];
  MOONWALK_STAGING.on = TAICHI_STAGING.on = STRETCH_STAGING.on = false;
  try { return f(); } finally { [MOONWALK_STAGING.on, TAICHI_STAGING.on, STRETCH_STAGING.on] = was; }
};
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
const flowOfClip = (c: HumanoidClip) => (c as { flow?: ClipFlow[] }).flow?.[0];

describe('moonwalk / tai chi / stretch words', () => {
  it('names the moonwalk, tai chi and a stretch routine', () => {
    for (const p of ['do the moonwalk', 'moonwalk', 'moonwalk across the stage']) expect(flowOf(p)?.kind, p).toBe('moonwalk');
    for (const p of ['do tai chi', 'practice tai chi', 'tai chi in the park']) expect(flowOf(p)?.kind, p).toBe('taichi');
    for (const p of ['stretch before running', 'warm up before a run', 'do some stretches', 'stretch your legs']) expect(flowOf(p)?.kind, p).toBe('stretch');
    expect(flowOf('do a quad stretch with your left leg')?.side).toBe('l');
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['moonwalk on the moon', 'the moon landing', 'walk like an astronaut on the moon', 'drink chai tea', 'stretch the truth', 'set a stretch goal',
      'walk a stretch of road', 'run a stretch', 'stretch your arms overhead', 'yawn and stretch', 'stretch out on the couch', 'go for a run'])
      expect(flowOf(p), p).toBeUndefined();
  });
});

describe('runs', () => {
  it('stage the whole clip; self-correct keeps every part; off = the old clip', () => {
    expect(flowRunOf(taichi)?.beats.map((b) => b.beatIndex)).toEqual([0, 1, 2]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(flowPart(stretch, 1, p)).toBe(true);
    expect(flowRunOf(decision('wave hello', [beat(0, {})], ['waves']))).toBeUndefined();
    for (const d of [moon, taichi, stretch]) {
      expect(old(() => flowRunOf(d))).toBeUndefined();
      expect(old(() => flowOfClip(compileClip(d)))).toBeUndefined();
    }
  });
});

describe('a moonwalk', () => {
  it('glides back 3-5 m at 0.3-0.5 m/s on alternating sliding feet, ends on the toes; the slides are exempt only in their windows', () => {
    const c = clipOf(moon);
    const f = flowOfClip(c)!;
    expect(f.kind).toBe('moonwalk');
    expect(f.dyn).toBe(true);
    expect(f.slides!.length).toBeGreaterThanOrEqual(10);
    expect(new Set(f.slides!.map((s) => s[0])).size).toBe(2);
    for (const [, a, z] of f.slides!) { expect(a).toBeGreaterThanOrEqual(f.t0); expect(z).toBeLessThanOrEqual(f.t1); }
    const m = flowMetrics(c, moon)!;
    expect(m.travelM).toBeGreaterThanOrEqual(3);
    expect(m.travelM).toBeLessThanOrEqual(5);
    expect(m.speed).toBeGreaterThanOrEqual(0.3);
    expect(m.speed).toBeLessThanOrEqual(0.5);
    expect(m.slideFrac).toBeGreaterThanOrEqual(0.4);
    expect(m.toeMs).toBeGreaterThanOrEqual(500);
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
});

describe('a tai chi form', () => {
  it('is slow and continuous, with soft knees and the weight shifting side to side', () => {
    const c = clipOf(taichi);
    expect(flowOfClip(c)?.kind).toBe('taichi');
    expect(c.durationMs).toBeGreaterThanOrEqual(12000);
    const m = flowMetrics(c, taichi)!;
    expect(m.wristP95).toBeLessThanOrEqual(1.2);
    expect(m.shiftM).toBeGreaterThanOrEqual(0.15);
    expect(m.kneeAng).toBeLessThanOrEqual(150);
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
});

describe('a stretch routine', () => {
  it('holds each quad (the hand on the foot), a calf and hamstring stretch, and a shoulder stretch on each arm', () => {
    const c = clipOf(stretch);
    const f = flowOfClip(c)!;
    expect(f.kind).toBe('stretch');
    for (const k of ['quad_l', 'quad_r', 'calf', 'hamstring', 'shoulder_l', 'shoulder_r']) expect(f.phases?.[k], k).toBeDefined();
    const m = flowMetrics(c, stretch)!;
    for (const part of m.quadMs.split(' ')) expect(Number(part.split(':')[1]), part).toBeGreaterThanOrEqual(1000);
    for (const part of m.quadCm.split(' ')) expect(Number(part.split(':')[1]), part).toBeLessThanOrEqual(6);
    expect(m.calfMs).toBeGreaterThanOrEqual(600);
    expect(m.hamMs).toBeGreaterThanOrEqual(600);
    expect(m.hamHinge).toBeGreaterThanOrEqual(45);
    expect(m.acrossMs).toBeGreaterThanOrEqual(800);
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
});
