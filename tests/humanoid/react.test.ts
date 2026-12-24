// Emotional reactions (react.ts, compile.ts reactSegment, checks.ts hopAt clip.react, props.ts POINT_HAND,
// selfcorrect.ts reactPart). docs/react.md. With HUMANOID_REACT=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { REACT_STAGING, reactOf, reactRunOf } from '../../src/humanoid/react.js';
import { reactPart } from '../../src/humanoid/direct/selfcorrect.js';
import { reactMetrics } from '../../scripts/react-metrics.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/react/before, seeds 5801 / 5803)
const t = (moveMs: number, holdMs: number) => ({ timing: { moveMs, holdMs } });
const scared = decision('get scared and jump back', [
  beat(0, { head: 'look_right', spine: 'lean_back', left_arm: 'hand_to_mouth', right_arm: 'cross_chest' }, t(550, 300)),
  beat(1, { head: 'look_right', spine: 'lean_back', left_arm: 'cross_chest', right_arm: 'cross_chest', legs: 'stand_wide' }, t(650, 500)),
], ['startles at something ahead', 'jumps backward']);
const tantrum = decision('throw a tantrum', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'cross_chest', right_arm: 'cross_chest' }, t(700, 300)),
  beat(1, { head: 'shake', spine: 'lean_forward', left_arm: 'fist_pump', right_arm: 'fist_pump', legs: 'march' }, t(600, 1800)),
  beat(2, { head: 'look_down', spine: 'slump', legs: 'stand' }, t(1400, 900)),
], ['winds up in frustration', 'throws a tantrum, shaking the head and pumping both fists', 'runs out of steam and slumps']);
const pointLaugh = decision('point and laugh', [
  beat(0, { head: 'nod', spine: 'lean_forward', right_arm: 'point_forward' }, t(900, 1200)),
], ['points forward and laughs']);
const hysterical = decision('laugh hysterically', [
  beat(0, { head: 'nod', spine: 'lean_forward', legs: 'crouch' }, t(700, 2400)),
], ['breaks into hysterical laughter']);

/** Runs f with the staging off (restoring whatever it was: under HUMANOID_REACT=0 it stays off). */
const old = <T>(f: () => T): T => { const was = REACT_STAGING.on; REACT_STAGING.on = false; try { return f(); } finally { REACT_STAGING.on = was; } };
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
type ReactRec = { kind: string; side: string; dyn: boolean; air: number[][]; flinch?: number[]; stim?: number; breaths?: number[]; looks?: number[]; pounds?: number[]; stamps?: number[]; huffs?: number[]; turn?: number[]; points?: number[][]; bouts?: number[][]; hz?: number; slaps?: number[]; tear?: number[] };
const reactOfClip = (c: HumanoidClip) => (c as { react?: ReactRec[] }).react?.[0];

describe('reaction words', () => {
  it('names the startle, the tantrum and the laugh (with the point, the big laugh)', () => {
    for (const p of ['get scared and jump back', 'get startled', 'jump in fright', 'flinch', 'flinches at a loud noise', 'jump out of your skin']) expect(reactOf(p)?.kind, p).toBe('startle');
    for (const p of ['throw a tantrum', 'have a meltdown', 'stomp your feet in anger', 'throw a fit', 'a toddler having a temper tantrum']) expect(reactOf(p)?.kind, p).toBe('tantrum');
    for (const p of ['point and laugh', 'laugh hysterically', 'laugh out loud', 'burst out laughing', 'crack up']) expect(reactOf(p)?.kind, p).toBe('laugh');
    expect(reactOf('point and laugh')).toMatchObject({ point: true });
    expect(reactOf('laugh hysterically')).toMatchObject({ big: true });
    expect(reactOf('burst out laughing')).toMatchObject({ big: true });
    expect(reactOf('laugh out loud')?.big).toBeUndefined();
    expect(reactOf('point and laugh with your left hand')?.side).toBe('l');
  });
  it('leaves look-alikes, other emotions and moving prompts alone', () => {
    for (const p of ['laughing stock', 'no laughing matter', 'scared of commitment', 'be afraid of spiders', 'look scared', 'jump back in time', 'jump-start the car', 'jump back', 'jump backward', 'nuclear meltdown', 'stomp your foot', 'stomp off angrily', 'angry stomp and point', 'cry', 'sneeze', 'nervously waiting', 'laugh and walk away', 'throw the ball', 'wave hello'])
      expect(reactOf(p), p).toBeUndefined();
  });
});

describe('reaction runs', () => {
  it('stage the whole clip; self-correct keeps every part; off = the old clip', () => {
    expect(reactRunOf(tantrum)?.beats.map((b) => b.beatIndex)).toEqual([0, 1, 2]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(reactPart(tantrum, 1, p)).toBe(true);
    expect(reactRunOf(decision('wave hello', [beat(0, {})], ['waves']))).toBeUndefined();
    expect(old(() => reactRunOf(scared))).toBeUndefined();
    expect(old(() => reactOfClip(compileClip(scared)))).toBeUndefined();
  });
});

describe('a startle', () => {
  it('flinches fast (shoulders up, head back, hands up), hops back, a hand to the chest, breathes, looks round', () => {
    const c = clipOf(scared);
    const r = reactOfClip(c)!;
    expect(r).toMatchObject({ kind: 'startle', dyn: true });
    expect(r.flinch![1] - r.flinch![0]).toBeLessThanOrEqual(150);
    expect(r.air.length).toBe(1);
    expect(r.breaths!.length).toBe(3);
    expect(r.looks!.length).toBe(3);
    const m = reactMetrics(c, scared)!;
    expect(m.flinchMs).toBeLessThanOrEqual(150);
    expect(m.flinchCm).toBeGreaterThan(35);
    expect(m.headBack).toBeGreaterThan(6);
    expect(m.shoulderCm).toBeGreaterThan(3);
    expect(m.backM).toBeGreaterThanOrEqual(0.35);
    expect(m.backM).toBeLessThanOrEqual(0.85);
    expect(m.airMs).toBeGreaterThan(150);
    expect(m.chestMs).toBeGreaterThan(1500);
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
});

describe('a tantrum', () => {
  it('pounds and stamps alternately with the head shaking, flails, then turns away with the arms crossed and huffs', () => {
    const c = clipOf(tantrum);
    const r = reactOfClip(c)!;
    expect(r.kind).toBe('tantrum');
    expect(r.pounds!.length).toBeGreaterThanOrEqual(7);
    expect(r.stamps!.length).toBeGreaterThanOrEqual(8);
    expect(r.huffs!.length).toBe(2);
    expect(r.turn).toBeDefined();
    const m = reactMetrics(c, tantrum)!;
    expect(m.stamps).toBeGreaterThanOrEqual(8);
    expect(m.pounds).toBeGreaterThanOrEqual(6);
    expect(m.shakes).toBeGreaterThanOrEqual(10);
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
});

describe('a laugh', () => {
  it('points at the target, then laughs in decaying 4-6 Hz bouts while half-pointing, wipes a tear', () => {
    const c = clipOf(pointLaugh);
    const r = reactOfClip(c)!;
    expect(r.kind).toBe('laugh');
    expect(r.points!.length).toBe(2);
    expect((c as { held?: { object: string }[] }).held?.some((h) => h.object === 'point')).toBe(true);
    const m = reactMetrics(c, pointLaugh)!;
    expect(m.hz).toBeGreaterThanOrEqual(3.8);
    expect(m.hz).toBeLessThanOrEqual(6);
    expect(m.amp).toBeGreaterThan(1.5);
    expect(m.decay).toBeLessThan(0.8);
    expect(m.pointMs).toBeGreaterThan(900);
    expect(m.tipBack).toBeGreaterThan(10);
    expect(r.tear).toBeDefined();
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
  it('hysterical: doubled over deep, slapping the thigh', () => {
    const c = clipOf(hysterical);
    const m = reactMetrics(c, hysterical)!;
    expect(m.leanFwd).toBeGreaterThan(30);
    expect(m.slaps).toBeGreaterThanOrEqual(2);
    expect(m.hz).toBeGreaterThanOrEqual(3.8);
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
});
