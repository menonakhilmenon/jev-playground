// Juggling, yoga balance poses and a jacket (jugyoga.ts, compile.ts jySegment, checks.ts hopAt clip.jugyoga,
// props.ts juggle balls / jacketObject / coat stand, selfcorrect.ts jyPart). docs/jugyoga.md.
// With HUMANOID_JUGGLE=0 / HUMANOID_YOGA=0 / HUMANOID_JACKET=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { JACKET_STAGING, JUGGLE_STAGING, YOGA_STAGING, jyOf, jyRunOf } from '../../src/humanoid/jugyoga.js';
import { jyPart } from '../../src/humanoid/direct/selfcorrect.js';
import { jyMetrics } from '../../scripts/jugyoga-metrics.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/jugyoga/before, seed 5901)
const t = (moveMs: number, holdMs: number) => ({ timing: { moveMs, holdMs } });
const juggle = decision('juggle', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'beckon', right_arm: 'beckon' }, t(800, 400)),
  beat(1, { head: 'shake', spine: 'lean_forward', left_arm: 'beckon', right_arm: 'beckon' }, t(900, 2400)),
], ['sets up to juggle imaginary objects', 'juggles in a steady alternating pattern']);
const tree = decision('do the yoga tree pose', [
  beat(0, { left_arm: 'raise_overhead', right_arm: 'raise_overhead' }, t(1200, 1200)),
], ['settles into a tree-pose balance with arms overhead']);
const warrior = decision('warrior two', [
  beat(0, { head: 'look_left', spine: 'proud_chest', left_arm: 'arm_out_side', right_arm: 'arm_out_side', legs: 'lunge_left' }, t(1200, 1100)),
], ['sets a wide stance and extends both arms into Warrior Two']);
const jacketOn = decision('put on a jacket', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'reach_forward', right_arm: 'reach_forward' }, t(800, 300)),
  beat(1, { left_arm: 'arm_out_side', right_arm: 'arm_out_side' }, t(1100, 500)),
], ['reaches for an invisible jacket', 'slips both arms into the jacket and settles it on the shoulders']);
const jacketOff = decision('take off your jacket', [
  beat(0, { head: 'look_down', spine: 'lean_forward', left_arm: 'cross_chest', right_arm: 'cross_chest' }, t(800, 300)),
  beat(1, { left_arm: 'swing_back', right_arm: 'swing_back' }, t(1100, 500)),
], ['brings both hands to the jacket front', 'shrugs the jacket off and lets both arms fall']);

/** Runs f with the staging off (restoring whatever it was). */
const old = <T>(f: () => T): T => {
  const was = [JUGGLE_STAGING.on, YOGA_STAGING.on, JACKET_STAGING.on];
  JUGGLE_STAGING.on = YOGA_STAGING.on = JACKET_STAGING.on = false;
  try { return f(); } finally { [JUGGLE_STAGING.on, YOGA_STAGING.on, JACKET_STAGING.on] = was; }
};
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
type Held = { object: string; ball?: { type: string; path: number[][] }; jacket?: { path: number[][] } };
const heldOf = (c: HumanoidClip) => (c as { held?: Held[] }).held ?? [];
const jyOfClip = (c: HumanoidClip) => (c as { jugyoga?: { kind: string; dyn: boolean; throws?: unknown[]; catches?: unknown[]; phases?: Record<string, number[]> }[] }).jugyoga?.[0];

describe('juggling / yoga / jacket words', () => {
  it('names the juggle, the tree, warrior two and the jacket on / off', () => {
    for (const p of ['juggle', 'juggle three balls', 'juggling', 'juggles with three balls', 'juggle some balls skillfully']) expect(jyOf(p)?.kind, p).toBe('juggle');
    for (const p of ['do the yoga tree pose', 'tree pose', 'stand on one leg yoga', 'yoga balance on one leg', 'hold a tree pose for a photo']) expect(jyOf(p)?.kind, p).toBe('tree');
    for (const p of ['warrior two', 'warrior pose', 'warrior 2', 'yoga warrior ii pose', 'virabhadrasana']) expect(jyOf(p)?.kind, p).toBe('warrior');
    for (const p of ['put on a jacket', 'put on your coat', 'put your jacket on', 'slip on a leather jacket']) expect(jyOf(p)?.kind, p).toBe('jacket_on');
    for (const p of ['take off your jacket', 'take your coat off', 'remove the jacket']) expect(jyOf(p)?.kind, p).toBe('jacket_off');
    expect(jyOf('tree pose on the left leg')?.side).toBe('r');
  });
  it('leaves look-alikes and moving prompts alone', () => {
    for (const p of ['juggle work and family', 'juggling responsibilities', 'juggle two jobs', 'family tree', 'warrior one', 'weekend warrior', 'jacket potato', 'dust jacket', 'straitjacket', 'put on a straitjacket', 'a coat of paint', 'walk and juggle', 'run in a jacket', 'climb a tree', 'stand on one leg', 'throw the ball'])
      expect(jyOf(p), p).toBeUndefined();
  });
});

describe('runs', () => {
  it('stage the whole clip; self-correct keeps every part; off = the old clip', () => {
    expect(jyRunOf(juggle)?.beats.map((b) => b.beatIndex)).toEqual([0, 1]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(jyPart(jacketOn, 1, p)).toBe(true);
    expect(jyRunOf(decision('wave hello', [beat(0, {})], ['waves']))).toBeUndefined();
    for (const d of [juggle, tree, warrior, jacketOn]) {
      expect(old(() => jyRunOf(d))).toBeUndefined();
      expect(old(() => jyOfClip(compileClip(d)))).toBeUndefined();
    }
  });
});

describe('a juggle', () => {
  it('a 3-ball cascade: every ball caught at the palm, ~2.5-3 throws/s, apex 15-35 cm over the head, none dropped', () => {
    const c = clipOf(juggle);
    const r = jyOfClip(c)!;
    expect(r.kind).toBe('juggle');
    const balls = heldOf(c).filter((h) => h.object === 'ball');
    expect(balls.length).toBe(3);
    expect(new Set(balls.map((b) => b.ball!.type)).size).toBe(3);
    expect(r.throws!.length).toBeGreaterThanOrEqual(15);
    const m = jyMetrics(c, juggle)!;
    expect(m.balls).toBe(3);
    expect(m.miss).toBeLessThan(1);
    expect(m.drops).toBe(0);
    expect(m.rate).toBeGreaterThanOrEqual(2.4);
    expect(m.rate).toBeLessThanOrEqual(3.1);
    expect(m.apex).toBeGreaterThan(15);
    expect(m.apex).toBeLessThan(35);
    expect(m.gaze).toBeGreaterThan(15);
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
});

describe('a tree pose', () => {
  it('the raised sole on the inner thigh, the knee turned out, the standing leg straight, prayer then overhead', () => {
    const c = clipOf(tree);
    const m = jyMetrics(c, tree)!;
    expect(Math.abs(m.thigh)).toBeLessThan(2);
    expect(m.turnout).toBeGreaterThan(60);
    expect(m.stand).toBeGreaterThan(172);
    expect(m.upMs).toBeGreaterThan(6000);
    expect(m.overheadMs).toBeGreaterThan(2500);
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
});

describe('warrior two', () => {
  it('a wide stance, the front knee bent over its ankle, the arms level, the gaze over the front hand', () => {
    const c = clipOf(warrior);
    expect(jyOfClip(c)).toMatchObject({ kind: 'warrior', dyn: true });
    const m = jyMetrics(c, warrior)!;
    expect(m.stance).toBeGreaterThan(1.05);
    expect(m.knee).toBeGreaterThan(90);
    expect(m.knee).toBeLessThan(115);
    expect(m.overAnkle).toBeLessThan(5);
    expect(m.armTilt).toBeLessThan(5);
    expect(m.armLine).toBeLessThan(8);
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
});

describe('a jacket', () => {
  it('on: taken off the stand, both sleeves threaded, shrugged on, lapels, zip; the sleeves stay on the arms', () => {
    const c = clipOf(jacketOn);
    const r = jyOfClip(c)!;
    expect(r.kind).toBe('jacket_on');
    for (const k of ['pick', 'sleeveA', 'swing', 'sleeveB', 'shrug', 'lapels', 'zip', 'on']) expect(r.phases?.[k], k).toBeDefined();
    expect(heldOf(c).some((h) => h.object === 'jacket' && (h.jacket?.path.length ?? 0) > 100)).toBe(true);
    expect((c as { seats?: { kind: string }[] }).seats?.some((s) => s.kind === 'coatstand')).toBe(true);
    const m = jyMetrics(c, jacketOn)!;
    expect(m.sleeveCm).toBeLessThan(2);
    expect(m.sleeveDeg).toBeLessThan(5);
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
  it('off: the same, backward, hung back on the stand', () => {
    const c = clipOf(jacketOff);
    expect(jyOfClip(c)?.kind).toBe('jacket_off');
    const m = jyMetrics(c, jacketOff)!;
    expect(m.sleeveCm).toBeLessThan(2);
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
});
