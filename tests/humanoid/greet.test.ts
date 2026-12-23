// Greetings with an implied partner (greet.ts, compile.ts greetSegment, selfcorrect.ts greetPart, judge/checks.ts
// clip.greet, handlook.ts gaze windows with a world point), and the throw's glove-arm clearance (throw.ts
// clearArmsOfTorso). docs/greet.md. With HUMANOID_GREET=0 the staging is off and the greeting tests fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { GREET_STAGING, greetOf, greetRoutine, greetRunOf, type ClipGreet } from '../../src/humanoid/greet.js';
import { THROW_CLEAR } from '../../src/humanoid/throw.js';
import { greetPart } from '../../src/humanoid/direct/selfcorrect.js';
import { greetMetrics } from '../../scripts/greet-metrics.js';
import { recommendedSampleCount, runHumanoidChecks, HUMANOID_HARD_CHECKS } from '../../src/humanoid/judge/checks.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import { restJoints } from '../../src/humanoid/skeleton.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/greet/before, seeds 4501-4502)
const shake = decision('shake hands with someone', [
  beat(0, { head: 'look_right', right_arm: 'point_forward' }, { hand: 'right', timing: { moveMs: 700, holdMs: 300 } } as Partial<BeatDecision>),
  beat(1, { spine: 'lean_forward', right_arm: 'reach_forward' }, { hand: 'right', timing: { moveMs: 600, holdMs: 1200 } } as Partial<BeatDecision>),
  beat(2, {}, { timing: { moveMs: 600, holdMs: 300 } }),
], ['offers a hand to shake', 'shakes hands', 'lets go and steps back']);
const firm = decision('give someone a firm handshake', [
  beat(0, { right_arm: 'reach_forward' }, { hand: 'right', timing: { moveMs: 700, holdMs: 300 } } as Partial<BeatDecision>),
  beat(1, { spine: 'lean_forward', right_arm: 'point_forward' }, { hand: 'right', timing: { moveMs: 600, holdMs: 1200 } } as Partial<BeatDecision>),
], ['reaches out a hand', 'gives a firm handshake']);
const high5 = decision('high five', [
  beat(0, { right_arm: 'raise_overhead' }, { hand: 'right', timing: { moveMs: 600, holdMs: 300 } } as Partial<BeatDecision>),
  beat(1, { right_arm: 'point_forward' }, { hand: 'right', tempo: 'snappy', timing: { moveMs: 400, holdMs: 600 } } as Partial<BeatDecision>),
], ['raises a hand for a high five', 'slaps the high five']);
const fist = decision('fist bump', [
  beat(0, { right_arm: 'fist_pump' }, { hand: 'right', timing: { moveMs: 600, holdMs: 300 } } as Partial<BeatDecision>),
  beat(1, { right_arm: 'point_forward' }, { hand: 'right', timing: { moveMs: 400, holdMs: 600 } } as Partial<BeatDecision>),
], ['makes a fist', 'bumps fists']);
const hug = decision('hug someone', [
  beat(0, { left_arm: 'arm_out_side', right_arm: 'arm_out_side' }, { timing: { moveMs: 700, holdMs: 300 } }),
  beat(1, { left_arm: 'cross_chest', right_arm: 'cross_chest' }, { root: 'step_forward', timing: { moveMs: 700, holdMs: 1500 } }),
], ['opens the arms wide', 'wraps the arms around someone in a hug']);
// "throw a ball" s4401 (out/ball/after): the glove arm went 9 cm into the chest in the follow-through
const throwD = decision('throw a ball', [
  beat(0, { head: 'look_right', spine: 'twist_right', left_arm: 'point_forward', right_arm: 'cross_chest' }, { hand: 'right', timing: { moveMs: 800, holdMs: 300 } } as Partial<BeatDecision>),
  beat(1, { spine: 'lean_forward', left_arm: 'swing_back', right_arm: 'point_forward', legs: 'step_left_forward' }, { root: 'step_forward', hand: 'right', tempo: 'snappy', easing: 'ease_out', timing: { moveMs: 700, holdMs: 600 } } as Partial<BeatDecision>),
], ['sets up an imaginary ball for the throw', 'throws the imaginary ball forward with the right hand']);

const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
const m = (d: SequenceDecision) => greetMetrics(clipOf(d), d);
const hardOf = (c: HumanoidClip, d: SequenceDecision) => runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) && !r.pass).map((r) => `${r.name}: ${r.detail}`);

describe('greeting words', () => {
  it('name the greeting and its variants', () => {
    expect(greetOf('shake hands with someone')).toMatchObject({ kind: 'shake', side: 'r' });
    expect(greetOf("shake someone's hand")).toMatchObject({ kind: 'shake' });
    expect(greetOf('give someone a firm handshake')).toMatchObject({ kind: 'shake', firm: true });
    expect(greetOf('shake hands with both hands')).toMatchObject({ kind: 'shake', twoHand: true });
    expect(greetOf('bow and shake hands')).toMatchObject({ kind: 'shake', bow: true });
    expect(greetOf('high five')).toMatchObject({ kind: 'high_five' });
    expect(greetOf('give me a high five')).toMatchObject({ kind: 'high_five' });
    expect(greetOf('fist bump')).toMatchObject({ kind: 'fist_bump' });
    expect(greetOf('fist bump and explode')).toMatchObject({ kind: 'fist_bump', explode: true });
    expect(greetOf('hug someone')).toMatchObject({ kind: 'hug' });
    expect(greetOf('give your friend a big hug')).toMatchObject({ kind: 'hug' });
  });
  it('leave the look-alikes alone', () => {
    for (const p of ['shake it off', 'shake your head', 'shake with fear', 'hug the wall', 'give me five minutes', 'shake your hands out', 'hug yourself', 'wave hello']) expect(greetOf(p), p).toBeUndefined();
  });
});

describe('greetings (staged; fail with HUMANOID_GREET=0)', () => {
  it('stage the whole clip and keep every part', () => {
    expect(GREET_STAGING.on).toBe(true);
    const r = greetRunOf(shake)!;
    expect(r.beats.map((b) => b.beatIndex)).toEqual([0, 1, 2]);
    expect(greetPart(shake, 1, 'right_arm') && greetPart(shake, 0, 'head') && greetPart(shake, 2, 'legs')).toBe(true);
    const c = clipOf(shake) as HumanoidClip & { greet?: ClipGreet[] };
    expect(c.greet?.[0]?.kind).toBe('shake');
  });
  it('shake: the hand at waist-to-belly height, palm vertical, 2-4 pumps at ~2.5 Hz, the eyes on the partner', () => {
    const r = m(shake);
    expect(r.hand).toBeGreaterThan(0.95);
    expect(r.hand).toBeLessThan(1.1);
    expect(r.palm).toBeLessThan(15);
    const [n, rate, amp] = r.pumps.split(' ').map((x) => parseFloat(x));
    expect(n).toBeGreaterThanOrEqual(2);
    expect(n).toBeLessThanOrEqual(4);
    expect(rate).toBeGreaterThan(2.1);
    expect(rate).toBeLessThan(2.9);
    expect(amp).toBeGreaterThan(5);
    expect(r.gaze).toBeLessThan(5);
    expect(hardOf(clipOf(shake), shake)).toEqual([]);
  });
  it('a firm shake pumps harder', () => {
    const a = parseFloat(m(shake).pumps.split(' ')[2]), b = parseFloat(m(firm).pumps.split(' ')[2]);
    expect(b).toBeGreaterThan(a + 1.5);
  });
  it('high five: the open palm forward at about head height', () => {
    const r = m(high5);
    expect(r.hand).toBeGreaterThan(1.7);
    expect(r.palm).toBeLessThan(25);
    expect(r.reach).toBeGreaterThan(25);
    expect(hardOf(clipOf(high5), high5)).toEqual([]);
  });
  it('fist bump: the knuckles forward at chest height', () => {
    const r = m(fist);
    expect(r.hand).toBeGreaterThan(1.12);
    expect(r.hand).toBeLessThan(1.35);
    expect(r.palm).toBeLessThan(20);
    expect(r.reach).toBeGreaterThan(30);
  });
  it('hug: both hands on the partner\'s back, the arms round (not through) the torso', () => {
    const r = m(hug);
    const held = parseFloat(r.hug);
    const [rhoMed, rhoMin] = r.hug.split('rho ')[1].split(' ')[0].split('/').map(Number);
    expect(held).toBeGreaterThan(1.2);
    expect(rhoMin).toBeGreaterThan(0.95);
    expect(rhoMed).toBeLessThan(1.8);
    expect(hardOf(clipOf(hug), hug)).toEqual([]);
  });
  it('bow and two-handed shakes solve', () => {
    const rest = restJoints();
    for (const spec of [greetOf('bow and shake hands')!, greetOf('shake hands with both hands')!]) {
      const res = greetRoutine({ run: { spec, beats: [{ beatIndex: 0 }] }, from: rest, rest, seed: 7 });
      const errs = res.keys.map((k, i) => (k.tMs > res.events.contact + 250 && k.tMs < res.events.release - 100 ? Math.max(...res.err[i].filter((e) => !Number.isNaN(e))) : 0));
      expect(Math.max(...errs)).toBeLessThan(0.03);
    }
  });
});

describe('the throw keeps the glove arm out of the chest', () => {
  it('passes limb_through_body (and fails it without the clearance)', () => {
    const c = compileClip(throwD);
    expect(hardOf(c, throwD).filter((x) => x.startsWith('limb_through_body'))).toEqual([]);
    expect(hardOf(c, throwD)).toEqual([]);
    const was = THROW_CLEAR.on;
    THROW_CLEAR.on = false;
    try {
      const c0 = compileClip(throwD);
      expect(hardOf(c0, throwD).some((x) => x.startsWith('limb_through_body'))).toBe(true);
    } finally { THROW_CLEAR.on = was; }
  });
});
