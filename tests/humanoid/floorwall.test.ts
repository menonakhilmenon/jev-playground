// A crawl, a climbing wall and a breakdance windmill (floorwall.ts, compile.ts flwSegment, checks.ts flwIn /
// flwFloorSupport clip.floorwall, props.ts laser_beams / crawl_bar / climb_wall / break_mat, selfcorrect.ts flwPart).
// docs/floorwall.md. With HUMANOID_CRAWL=0 / HUMANOID_CLIMBWALL=0 / HUMANOID_WINDMILL=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { CLIMBWALL_STAGING, CRAWL_STAGING, WINDMILL_STAGING, flwOf, flwRunOf } from '../../src/humanoid/floorwall.js';
import { flwPart } from '../../src/humanoid/direct/selfcorrect.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import { flwMetrics } from '../../scripts/floorwall-metrics.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);
const t = (moveMs: number, holdMs: number) => ({ timing: { moveMs, holdMs } });

// the router's kind of picks in the UI-path runs (out/floorwall/before)
const laser = decision('crawl under a laser beam', [
  beat(0, { spine: 'lean_forward', legs: 'crouch' }, t(900, 300)),
  beat(1, { head: 'look_up', spine: 'lean_forward', legs: 'crouch' }, { ...t(1200, 400), root: 'step_forward' }),
  beat(2, {}, t(900, 300)),
], ['drops low to the floor', 'crawls forward under the beam', 'stands up on the far side']);
const fours = decision('crawl on hands and knees', [
  beat(0, { spine: 'lean_forward', legs: 'kneel' }, t(900, 300)),
  beat(1, { spine: 'lean_forward', legs: 'kneel' }, { ...t(1200, 400), root: 'step_forward' }),
], ['gets down on hands and knees', 'crawls forward']);
const climb = decision('rock climb up a wall', [
  beat(0, { head: 'look_up', left_arm: 'raise_overhead' }, t(900, 300)),
  beat(1, { head: 'look_up', left_arm: 'raise_overhead', right_arm: 'raise_overhead', legs: 'crouch' }, t(1100, 400)),
  beat(2, {}, t(900, 300)),
], ['reaches for the first hold', 'climbs the wall hold by hold', 'drops down to the mat']);
const mill = decision('breakdance windmill', [
  beat(0, { spine: 'twist_left', legs: 'stand_wide' }, t(900, 300)),
  beat(1, { spine: 'lean_forward', legs: 'crouch' }, t(900, 300)),
  beat(2, { spine: 'lean_back', legs: 'stand_wide' }, t(1200, 400)),
], ['toprocks', 'drops to the floor', 'spins through windmills']);

const SW = [CRAWL_STAGING, CLIMBWALL_STAGING, WINDMILL_STAGING];
const old = <T>(f: () => T): T => {
  const was = SW.map((s) => s.on);
  for (const s of SW) s.on = false;
  try { return f(); } finally { SW.forEach((s, i) => (s.on = was[i])); }
};
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
type Flw = { kind: string; floor: number[][]; hang: number[][]; dyn: number[][]; drop: number[][]; rotations?: number[][]; freeze?: number[]; gait?: number[]; low?: boolean; under?: string };
const flwOfClip = (c: HumanoidClip) => (c as { floorwall?: Flw[] }).floorwall?.[0];
const seatsOf = (c: HumanoidClip) => (c as { seats?: { kind: string }[] }).seats ?? [];
const judged = (c: HumanoidClip, d: SequenceDecision) => {
  const r = runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d);
  return Object.fromEntries(r.map((x) => [x.name, x]));
};
const passesJudge = (c: HumanoidClip, d: SequenceDecision) => {
  const r = judged(c, d);
  for (const n of [...HUMANOID_HARD_CHECKS, 'smoothness', 'balance', 'feet_grounded', 'foot_sliding']) if (r[n]) expect(r[n].pass, `${d.prompt}: ${n} ${r[n].detail}`).toBe(true);
  expect(c.durationMs).toBeLessThan(15000);
};

describe('crawl / climbing-wall / windmill words', () => {
  it('names each family', () => {
    for (const p of ['crawl under a laser beam', 'army crawl', 'crawl on hands and knees', 'crawl under a fence', 'crawl like a baby', 'commando crawl under the wire']) expect(flwOf(p)?.kind, p).toBe('crawl');
    for (const p of ['rock climb up a wall', 'climb a climbing wall', 'go bouldering', 'rock climbing']) expect(flwOf(p)?.kind, p).toBe('climbwall');
    for (const p of ['breakdance windmill', 'do a windmill', 'breakdance', 'do the windmill dance move', 'break dancing in the rain']) expect(flwOf(p)?.kind, p).toBe('windmill');
    expect(flwOf('crawl under a laser beam')).toMatchObject({ low: true, under: 'laser' });
    expect(flwOf('army crawl')?.low).toBe(true);
    expect(flwOf('crawl under a fence')?.under).toBe('fence');
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['go on a pub crawl', 'stuck in a traffic crawl', 'it makes my skin crawl', 'climb the corporate ladder', 'climb down from an argument', 'a windmill on a farm', 'tilting at windmills', 'do arm windmills', 'climb a rope', 'climb a ladder', 'climb the stairs', 'crawl into bed'])
      expect(flwOf(p), p).toBeUndefined();
  });
});

describe('runs', () => {
  it('stage the whole clip; self-correct keeps every part; off = the old clip', () => {
    expect(flwRunOf(laser)?.beats.map((b) => b.beatIndex)).toEqual([0, 1, 2]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(flwPart(mill, 1, p)).toBe(true);
    expect(flwRunOf(decision('wave hello', [beat(0, {})], ['waves']))).toBeUndefined();
    for (const d of [laser, climb, mill]) {
      expect(old(() => flwRunOf(d))).toBeUndefined();
      expect(old(() => flwOfClip(compileClip(d)))).toBeUndefined();
    }
  }, 60000);
});

describe('a crawl', () => {
  it('under laser beams on the belly: 2 m+ along, opposite arm and knee, the back under the beams, up on the far side', () => {
    const c = clipOf(laser);
    const r = flwOfClip(c)!;
    expect(r).toMatchObject({ kind: 'crawl', low: true, under: 'laser' });
    expect(seatsOf(c).some((s) => s.kind === 'laser_beams')).toBe(true);
    const m = flwMetrics(c, 'crawl');
    expect(m.travel!).toBeGreaterThan(2);
    expect(m.contra!).toBeGreaterThan(0.8);
    expect(m.clear!).toBeGreaterThan(0);
    passesJudge(c, laser);
  }, 60000);
  it('on hands and knees: the diagonal gait, up at the end', () => {
    const c = clipOf(fours);
    expect(flwOfClip(c)?.kind).toBe('crawl');
    const m = flwMetrics(c, 'crawl');
    expect(m.travel!).toBeGreaterThan(2);
    expect(m.contra!).toBeGreaterThan(0.8);
    passesJudge(c, fours);
  }, 60000);
});

describe('a climbing wall', () => {
  it('hold to hold up a wall (3+ limbs on holds), 2 m+ up, the drop to the pad, a bent-knee landing; the judge sees the hang', () => {
    const c = clipOf(climb);
    const r = flwOfClip(c)!;
    expect(r.kind).toBe('climbwall');
    expect(r.hang.length).toBe(1);
    expect(r.drop.length).toBe(1);
    expect(seatsOf(c).some((s) => s.kind === 'climb_wall')).toBe(true);
    const m = flwMetrics(c, 'climbwall');
    expect(m.height!).toBeGreaterThan(1.8);
    expect(m.onWall!).toBeGreaterThan(2.7);
    expect(m.holdD!).toBeLessThan(8);
    passesJudge(c, climb);
  }, 60000);
});

describe('a windmill', () => {
  it('toprock, down, 3+ windmills on the shoulders with the legs in a V, a baby freeze, up', () => {
    const c = clipOf(mill);
    const r = flwOfClip(c)!;
    expect(r.kind).toBe('windmill');
    expect(r.rotations!.length).toBeGreaterThanOrEqual(3);
    expect(r.freeze).toBeDefined();
    const m = flwMetrics(c, 'windmill');
    expect(m.rots!).toBeGreaterThanOrEqual(3);
    expect(m.spread!).toBeGreaterThan(60);
    expect(m.support!).toBeLessThan(20);
    passesJudge(c, mill);
  }, 60000);
});
