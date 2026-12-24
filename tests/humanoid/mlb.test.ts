// The macarena, tying the shoes, looking through binoculars (mlb.ts, compile.ts mlbSegment, checks.ts hopAt clip.mlb,
// selfcorrect.ts mlbPart, props.ts laces / binoculars). docs/mlb.md.
// With HUMANOID_MACARENA=0 / HUMANOID_SHOES=0 / HUMANOID_BINOCULARS=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { BINOCULARS_STAGING, MACARENA_SHORT, MACARENA_STAGING, SHOES_STAGING, mlbOf, mlbRunOf, type ClipMlb } from '../../src/humanoid/mlb.js';
import { mlbPart } from '../../src/humanoid/direct/selfcorrect.js';
import { mlbMetrics } from '../../scripts/mlb-metrics.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/mlb/before, seed 6201)
const t = (moveMs: number, holdMs: number) => ({ timing: { moveMs, holdMs } });
const mac = decision('do the macarena', [
  beat(0, { left_arm: 'reach_forward', right_arm: 'reach_forward' }, t(900, 200)),
  beat(1, { left_arm: 'cross_chest', right_arm: 'cross_chest' }, t(900, 200)),
  beat(2, { left_arm: 'hands_on_hips', right_arm: 'hands_on_hips', legs: 'hip_sway' }, t(900, 300)),
], ['reaches both arms forward, right first then left', 'crosses the arms to opposite shoulders', 'rolls the hips, then hops into a quarter-turn left']);
const shoes = decision('tie your shoes', [
  beat(0, { spine: 'lean_forward', left_arm: 'reach_down', right_arm: 'reach_down', legs: 'kneel_left' }, t(1000, 600)),
  beat(1, {}, t(900, 300)),
], ['kneels and reaches down to the laces', 'stands back up']);
const bino = decision('look through binoculars', [
  beat(0, { left_arm: 'hands_to_face', right_arm: 'hands_to_face' }, t(800, 500)),
  beat(1, { head: 'look_left' }, t(1200, 600)),
], ['raises the binoculars to the eyes', 'scans the horizon slowly']);

/** Runs f with the staging off (restoring whatever it was). */
const old = <T>(f: () => T): T => {
  const was = [MACARENA_STAGING.on, SHOES_STAGING.on, BINOCULARS_STAGING.on];
  MACARENA_STAGING.on = SHOES_STAGING.on = BINOCULARS_STAGING.on = false;
  try { return f(); } finally { [MACARENA_STAGING.on, SHOES_STAGING.on, BINOCULARS_STAGING.on] = was; }
};
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
const mlbOfClip = (c: HumanoidClip) => (c as { mlb?: ClipMlb[] }).mlb?.[0];
const heldOf = (c: HumanoidClip, o: string) => (c as { held?: { object: string; mlb?: { path: number[][] } }[] }).held?.find((h) => h.object === o);

describe('macarena / shoes / binoculars words', () => {
  it('names the macarena, tying the shoes and binoculars', () => {
    for (const p of ['do the macarena', 'macarena dance']) expect(mlbOf(p)?.kind, p).toBe('macarena');
    for (const p of ['tie your shoes', 'tie your shoelaces', 'lace up your boots', 'tie the laces of your right shoe']) expect(mlbOf(p)?.kind, p).toBe('shoes');
    for (const p of ['look through binoculars', 'use binoculars', 'bird watching', 'go birdwatching']) expect(mlbOf(p)?.kind, p).toBe('binoculars');
    expect(mlbOf('tie your right shoe')?.side).toBe('r');
    expect(mlbOf('tie your shoes')?.side).toBe('l');
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['tie the knot', 'tied up at work', 'walk a mile in your shoes', 'binocular vision', 'eat macaroni', 'listen to the macarena', 'buy new shoes', 'reach for your shoe', 'tie a tie', 'pick up your shoes'])
      expect(mlbOf(p), p).toBeUndefined();
  });
});

describe('runs', () => {
  it('stage the whole clip; self-correct keeps every part; off = the old clip', () => {
    expect(mlbRunOf(mac)?.beats.map((b) => b.beatIndex)).toEqual([0, 1, 2]);
    for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(mlbPart(shoes, 1, p)).toBe(true);
    expect(mlbRunOf(decision('wave hello', [beat(0, {})], ['waves']))).toBeUndefined();
    for (const d of [mac, shoes, bino]) {
      expect(old(() => mlbRunOf(d))).toBeUndefined();
      expect(old(() => mlbOfClip(compileClip(d)))).toBeUndefined();
    }
  });
});

describe('the macarena', () => {
  it('runs one 16-count cycle at ~103 BPM with the hands on the body, a hip swirl and a quarter-turn jump, within 15 s', () => {
    const c = clipOf(mac);
    const f = mlbOfClip(c)!;
    expect(f.kind).toBe('macarena');
    expect(f.counts!.length).toBe(16);
    expect(f.bpm!).toBeGreaterThanOrEqual(100);
    expect(f.bpm!).toBeLessThanOrEqual(106);
    expect(f.air.length).toBe(1);
    expect(f.turns).toEqual([90]);
    expect(c.durationMs).toBeLessThanOrEqual(15000);
    const m = mlbMetrics(c, mac)!;
    for (const k of ['shCm', 'headCm', 'hipCm', 'buttCm'] as const) expect(m[k], k).toBeLessThanOrEqual(6);
    expect(m.outMs).toBeGreaterThanOrEqual(1000);
    expect(m.swirlCm).toBeGreaterThanOrEqual(8);
    expect(m.swirlCm).toBeLessThanOrEqual(12);
    expect(m.loops).toBeGreaterThanOrEqual(2);
    expect(m.jumps).toBe(1);
    expect(m.turnDeg).toBe(90);
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
  it('dances two cycles when asked twice; HUMANOID_MACARENA_SHORT=0 gives the old two cycles', () => {
    expect(mlbOf('do the whole macarena twice')?.cycles).toBe(2);
    expect(mlbOf('do the macarena')?.cycles).toBe(1);
    const twice = decision('do the whole macarena twice', mac.beats as BeatDecision[], ['reaches both arms forward, right first then left', 'crosses the arms to opposite shoulders', 'rolls the hips, then hops into a quarter-turn left']);
    const f2 = mlbOfClip(compileClip(twice))!;
    expect(f2.counts!.length).toBe(32);
    expect(f2.turns).toEqual([90, 180]);
    const was = MACARENA_SHORT.on;
    MACARENA_SHORT.on = false;
    try {
      expect(mlbOf('do the macarena')?.cycles).toBeUndefined();
      const f0 = mlbOfClip(compileClip(mac))!;
      expect(f0.counts!.length).toBe(32);
      expect(f0.air.length).toBe(2);
    } finally { MACARENA_SHORT.on = was; }
  });
});

describe('tying the shoes', () => {
  it('kneels, works the laces at the front shoe (pulls apart, loops, a double knot) with a lace prop, stands', () => {
    const c = clipOf(shoes);
    const f = mlbOfClip(c)!;
    expect(f.kind).toBe('shoes');
    for (const k of ['down', 'tie', 'knot', 'loops', 'bow', 'double', 'up']) expect(f.phases?.[k], k).toBeDefined();
    expect(f.pulls!.length).toBe(3);
    const L = heldOf(c, 'laces')!;
    expect(L.mlb!.path[0].length).toBe(1 + 24 * 3);
    const m = mlbMetrics(c, shoes)!;
    expect(m.kneelMs).toBeGreaterThanOrEqual(4000);
    expect(m.atShoeMs).toBeGreaterThanOrEqual(4000);
    expect(m.spreadCm).toBeGreaterThanOrEqual(20);
    expect(m.pulls).toBeGreaterThanOrEqual(3);
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
});

describe('binoculars', () => {
  it('raises a pair to the eyes, scans 35-40 deg each way, pauses, lowers them and points', () => {
    const c = clipOf(bino);
    const f = mlbOfClip(c)!;
    expect(f.kind).toBe('binoculars');
    expect(f.focus!.length).toBe(3);
    expect(f.scan!.length).toBe(2);
    for (const k of ['raise', 'scan', 'spot', 'lower', 'point']) expect(f.phases?.[k], k).toBeDefined();
    const m = mlbMetrics(c, bino)!;
    expect(m.atEyesMs).toBeGreaterThanOrEqual(7000);
    expect(m.scanDeg).toBeGreaterThanOrEqual(60);
    expect(m.scanRev).toBeGreaterThanOrEqual(2);
    expect(m.propCm as number).toBeLessThanOrEqual(2.5);
    expect(m.pointMs).toBeGreaterThanOrEqual(600);
    expect(c.durationMs).toBeLessThanOrEqual(15000);
    expect(m.tier1).toBe('pass');
    expect(m.smooth).toBe('pass');
  });
});
