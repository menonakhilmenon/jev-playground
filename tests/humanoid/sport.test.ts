// Stick and ball sports: a hockey slapshot, a volleyball spike, a cricket delivery (sport.ts, staged through swing.ts's
// run: swingOf asks sportOf first, swingRoutine hands the kind to sportProg; props.ts stick / puck / volleyball /
// cricket ball / net / pitch / goal; compile.ts skates on a rink; judge/checks.ts per-window speed limits).
// docs/sport.md. With HUMANOID_SLAPSHOT=0 / HUMANOID_SPIKE=0 / HUMANOID_CRICKET=0 the staging is off and these fail.
import { describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 60000 });
import { compileClip } from '../../src/humanoid/compile.js';
import { SPORT_STAGING, cricketOf, sportOf } from '../../src/humanoid/sport.js';
import { swingOf, swingRunOf } from '../../src/humanoid/swing.js';
import { fwOf } from '../../src/humanoid/fencebowl.js';
import { sportMetrics } from '../../scripts/sport-metrics.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[], seed = 7501): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
  lively: { seed, stance: 'staggered', intensity: 'subtle', headTilt: 'level' },
} as unknown as SequenceDecision);

// (the router's picks in the UI-path runs, out/sport2/before, with its custom arm poses swapped for stock ones)
const slap = decision('take a hockey slapshot', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'reach_forward' }),
  beat(1, { head: 'look_down', spine: 'twist_right', left_arm: 'reach_forward', right_arm: 'swing_back', legs: 'stand_wide' }),
  beat(2, { spine: 'lean_forward', left_arm: 'point_forward', right_arm: 'point_forward', legs: 'lunge_left' }, { root: 'step_forward' } as Partial<BeatDecision>),
], ['spots the puck and squares up', 'winds the stick back for a slapshot', 'drives through the puck with a slapshot']);
const spike = decision('spike a volleyball', [
  beat(0, { head: 'look_up', spine: 'lean_forward', left_arm: 'raise_overhead', right_arm: 'swing_back', legs: 'crouch' }),
  beat(1, { head: 'look_up', spine: 'lean_forward', left_arm: 'arm_out_side', right_arm: 'raise_overhead', legs: 'jump_tuck' }, { root: 'hop' } as Partial<BeatDecision>),
  beat(2, { head: 'look_left', legs: 'stand_wide' }),
], ['tracks the ball and loads for the spike', 'jumps and drives the right arm overhead to spike the ball', 'lands and settles']);
const bowl = decision('bowl a cricket ball', [
  beat(0, { spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'swing_back', legs: 'step_left_forward' }, { root: 'step_forward' } as Partial<BeatDecision>),
  beat(1, { spine: 'twist_left', left_arm: 'point_forward', right_arm: 'raise_overhead', legs: 'lunge_left' }),
  beat(2, { right_arm: 'cross_chest' }),
], ['sets the line and starts the run-up', 'drives the right arm overhead into the delivery', 'finishes the follow-through']);
const bouncer = decision('bowl a bouncer', bowl.beats, ['runs in', 'bowls short', 'follows through'], 7502);

const clips = new Map<string, HumanoidClip>();
const key = (d: SequenceDecision) => `${d.prompt}#${(d as { lively?: { seed: number } }).lively?.seed}`;
const clipOf = (d: SequenceDecision) => { if (!clips.has(key(d))) clips.set(key(d), compileClip(d)); return clips.get(key(d))!; };
const m = (d: SequenceDecision) => sportMetrics(clipOf(d), d);
const num = (s: string, i = 0) => Number((s.match(/-?[\d.]+/g) ?? [])[i]);
const fails = (d: SequenceDecision) => { const c = clipOf(d); return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((r) => !r.pass && ((HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name) || ['smoothness', 'foot_sliding', 'feet_grounded', 'balance'].includes(r.name))).map((r) => `${r.name}: ${r.detail}`); };
const swingKind = (c: HumanoidClip) => (c as { swing?: { kind: string }[] }).swing?.[0]?.kind;

describe('sport words', () => {
  it('reads the sport', () => {
    for (const p of ['take a hockey slapshot', 'hockey slapshot', 'a slap shot', 'shoot a hockey puck', 'play ice hockey', 'playing hockey']) expect(sportOf(p, 'r')?.kind, p).toBe('slapshot');
    for (const p of ['spike a volleyball', 'volleyball spike', 'play volleyball', 'spike the ball', 'play beach volleyball']) expect(sportOf(p, 'r')?.kind, p).toBe('spike');
    for (const p of ['bowl a cricket ball', 'bowl in cricket', 'bowl a bouncer', 'bowl a yorker', 'fast bowling', 'bowl like a fast bowler']) expect(sportOf(p, 'r')?.kind, p).toBe('cricket');
    expect(sportOf('bowl a bouncer', 'r')?.bouncer).toBe(true);
    expect(sportOf('bowl a cricket ball', 'r')?.bouncer).toBeUndefined();
    // (swing.ts asks it first)
    expect(swingOf('take a hockey slapshot')?.kind).toBe('slapshot');
    expect(swingOf('spike a volleyball with the left hand')?.side).toBe('l');
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['play hooky', 'hockey mom', 'a hockey stick graph', 'watch hockey on tv', 'spike in prices', 'a spiked drink', 'spike the punch', 'a volley of insults', 'cricket chirping', 'the chirping of crickets', "it's not cricket", 'a bowl of soup', 'bowl me over', 'go bowling', 'bowl a strike', 'walk forward', 'play field hockey', 'watch volleyball'])
      expect(sportOf(p, 'r'), p).toBeUndefined();
  });
  it('separates cricket from ten-pin bowling', () => {
    for (const p of ['bowl a cricket ball', 'bowl in cricket', 'bowl a bouncer']) { expect(cricketOf(p), p).toBe(true); expect(fwOf(p), p).toBeUndefined(); }
    for (const p of ['go bowling', 'bowl a strike', 'roll a bowling ball', 'go ten-pin bowling']) { expect(cricketOf(p), p).toBe(false); expect(fwOf(p)?.kind, p).toBe('bowl'); }
  });
  it('switches off per sport', () => {
    const was = { ...SPORT_STAGING };
    try {
      SPORT_STAGING.slapshot = false; expect(sportOf('take a hockey slapshot', 'r')).toBeUndefined(); expect(sportOf('spike a volleyball', 'r')?.kind).toBe('spike');
      SPORT_STAGING.spike = false; expect(sportOf('spike a volleyball', 'r')).toBeUndefined();
      SPORT_STAGING.cricket = false; expect(sportOf('bowl a cricket ball', 'r')).toBeUndefined(); expect(cricketOf('bowl a bouncer')).toBe(false);
      expect(swingRunOf(slap)).toBeUndefined();
    } finally { Object.assign(SPORT_STAGING, was); }
  });
});

describe('a hockey slapshot', () => {
  it('on skates on a rink: a stick, a high wind-up, the blade onto the ice at the puck, the puck into the goal at ~32 m/s, a low follow-through', () => {
    const c = clipOf(slap);
    expect(swingKind(c)).toBe('slapshot');
    const r = m(slap);
    for (const p of ['stick', 'puck', 'hockey_goal', 'iceskates']) expect(r.prop, p).toContain(p);
    // (the blade's top above the shoulders)
    expect(num(r.a, 1)).toBeGreaterThan(30);
    // (the blade down to the ice, within ~25 cm of the puck)
    expect(num(r.b, 0)).toBeLessThan(6);
    expect(Math.abs(num(r.b, 1))).toBeLessThan(30);
    expect(num(r.c, 0)).toBeGreaterThan(20);
    expect(num(r.d, 0)).toBeGreaterThanOrEqual(25);
    expect(num(r.d, 0)).toBeLessThanOrEqual(40);
    expect(r.d).toContain('goal');
    // (the weight back at the top, forward after contact)
    expect(num(r.e, 0)).toBeLessThan(0);
    expect(num(r.e, 1)).toBeGreaterThan(0);
    expect(num(r.f, 0)).toBeLessThan(1.0);
    expect(fails(slap)).toEqual([]);
  });
});

describe('a volleyball spike', () => {
  it('a 3-step approach, a two-foot jump of ~0.5-0.65 m, the bow, contact high in front, the ball down over the net, a two-foot landing', () => {
    const c = clipOf(spike);
    expect(swingKind(c)).toBe('spike');
    const r = m(spike);
    for (const p of ['volleyball', 'volleyball_net']) expect(r.prop, p).toContain(p);
    expect(num(r.a, 0)).toBe(3);
    expect(num(r.b, 0)).toBeGreaterThanOrEqual(50);
    expect(num(r.b, 0)).toBeLessThanOrEqual(70);
    // (contact over the standing reach, before the apex)
    expect(num(r.c, 0)).toBeGreaterThan(num(r.c, 1) + 0.25);
    expect(num(r.d, 0)).toBeGreaterThan(12);
    // (driven down, over the tape)
    expect(num(r.e, 0)).toBeGreaterThan(18);
    expect(num(r.e, 1)).toBeLessThan(-5);
    expect(num(r.e, 2)).toBeGreaterThan(0);
    // (the body never reaches the net)
    expect(num(r.e, 4)).toBeGreaterThan(0);
    // (the hand behind the head; the other hand above it)
    expect(num(r.f, 1)).toBeGreaterThan(15);
    expect(num(r.f, 2)).toBeGreaterThan(20);
    // (both feet down together, the knees bent)
    expect(num(r.g, 0)).toBeLessThan(60);
    expect(num(r.g, 1)).toBeGreaterThan(40);
    expect(fails(spike)).toEqual([]);
  });
});

describe('a cricket delivery', () => {
  it('a 7-9 stride run-up, the bound, side-on at the back foot, a straight arm over the top, the ball bouncing on to the stumps, the follow-through', () => {
    const c = clipOf(bowl);
    expect(swingKind(c)).toBe('cricket');
    const r = m(bowl);
    for (const p of ['cricket', 'cricket_pitch']) expect(r.prop, p).toContain(p);
    expect(num(r.a, 0)).toBeGreaterThanOrEqual(6);
    expect(num(r.a, 1)).toBeGreaterThan(4);
    expect(num(r.b, 0)).toBeGreaterThan(8);
    // (the shoulders side-on at the back foot's landing)
    expect(num(r.c, 1)).toBeGreaterThan(70);
    // (the elbow within the 15 deg law)
    expect(num(r.d, 0)).toBeLessThanOrEqual(15);
    // (released high, the arm near vertical)
    expect(num(r.e, 0)).toBeGreaterThan(1.8);
    expect(num(r.e, 1)).toBeLessThan(25);
    expect(num(r.f, 0)).toBeGreaterThan(22);
    expect(num(r.f, 1)).toBeGreaterThan(2);
    expect(num(r.f, 2)).toBeLessThan(0.71);
    // (across the body; running on)
    expect(num(r.g, 0)).toBeGreaterThan(5);
    expect(num(r.g, 1)).toBeGreaterThan(1.5);
    expect(fails(bowl)).toEqual([]);
  });
  it('a bouncer pitches short and rears to head height', () => {
    const r = m(bouncer);
    expect(num(r.f, 1)).toBeGreaterThan(7);
    expect(num(r.f, 2)).toBeGreaterThan(1.2);
    expect(fails(bouncer)).toEqual([]);
  });
});
