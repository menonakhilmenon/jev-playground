// The hula hoop, the floss and salsa (mlb.ts hulaProg / flossProg / salsaProg, compile.ts mlbSegment, checks.ts hopAt
// clip.mlb, selfcorrect.ts mlbPart, props.ts the hoop). docs/party.md.
// With HUMANOID_HULA=0 / HUMANOID_FLOSS=0 / HUMANOID_SALSA=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { FLOSS_STAGING, HULA_STAGING, SALSA_STAGING, mlbOf, mlbRunOf, type ClipMlb } from '../../src/humanoid/mlb.js';
import { mlbPart } from '../../src/humanoid/direct/selfcorrect.js';
import { partyMetrics } from '../../scripts/party-metrics.js';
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
// the planner's beats in the UI-path runs (out/dance3/before, seed 7701)
const hula = decision('hula hoop', [
  beat(0, { left_arm: 'raise_side', right_arm: 'raise_side', legs: 'stand_wide' }, t(900, 4000)),
], ['circles the hips to keep the hoop spinning']);
const floss = decision('do the floss dance', [
  beat(0, { left_arm: 'reach_forward', right_arm: 'reach_back' }, t(500, 2500)),
  beat(1, { left_arm: 'reach_back', right_arm: 'reach_forward' }, t(500, 2500)),
], ['swings the arms to the right, hips left', 'swings the arms to the left, hips right']);
const salsa = decision('dance salsa', [
  beat(0, { legs: 'step_forward' }, t(500, 200)),
  beat(1, { legs: 'stand' }, t(500, 200)),
  beat(2, { legs: 'step_back' }, t(500, 200)),
], ['steps forward on the left', 'replaces the weight', 'steps back on the right']);
const mlbOfClip = (c: HumanoidClip) => (c as { mlb?: ClipMlb[] }).mlb?.[0];
const clips = new Map<SequenceDecision, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d)) clips.set(d, compileClip(d)); return clips.get(d)!; };

describe('party dance words', () => {
  it('names the hula hoop, the floss and salsa; leaves look-alikes alone', () => {
    for (const p of ['hula hoop', 'spin a hula hoop', 'do the hula hoop', 'hula hooping', 'spin a hoop around your waist']) expect(mlbOf(p)?.kind, p).toBe('hula');
    for (const p of ['do the floss dance', 'floss', 'the floss', 'do the floss', 'flossing', 'floss like the backpack kid', 'do the fortnite floss']) expect(mlbOf(p)?.kind, p).toBe('floss');
    for (const p of ['dance salsa', 'salsa dancing', 'do a salsa step', 'salsa dance', 'dance the salsa', 'salsa']) expect(mlbOf(p)?.kind, p).toBe('salsa');
    for (const p of ['salsa recipe', 'make salsa', 'eat chips and salsa', 'listen to salsa music', 'floss your teeth', 'dental floss', 'brush and floss', 'floss between your teeth', 'candy floss',
      'jump through hoops', 'basketball hoop', 'shoot a basketball through the hoop', 'spin a hoop on your arm', 'buy a hula hoop'])
      expect(mlbOf(p), p).toBeUndefined();
  });
  it('stages the whole clip; self-correct keeps every part; off = the old clip', () => {
    for (const [d, sw] of [[hula, HULA_STAGING], [floss, FLOSS_STAGING], [salsa, SALSA_STAGING]] as const) {
      expect(mlbRunOf(d)?.beats.map((b) => b.beatIndex)).toEqual(d.beats.map((b) => b.beatIndex));
      for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(mlbPart(d, 0, p)).toBe(true);
      const was = sw.on;
      sw.on = false;
      try {
        expect(mlbRunOf(d)).toBeUndefined();
        expect(mlbOfClip(compileClip(d))).toBeUndefined();
      } finally { sw.on = was; }
    }
  });
});

const judged = (m: { tier1: string; smooth: string; balance: string; grounded: string; sliding: string; timing: string }) => {
  expect(m.tier1).toBe('pass');
  for (const k of ['smooth', 'balance', 'grounded', 'sliding', 'timing'] as const) expect(m[k], k).toBe('pass');
};

describe('the hula hoop', () => {
  it('spins a hoop round the waist at 1.8-2.2 rev/s with the hips circling, the arms out and up, and catches it', () => {
    const c = clipOf(hula);
    const f = mlbOfClip(c)!;
    expect(f.kind).toBe('hula');
    expect(f.hoop!.hz).toBeGreaterThanOrEqual(1.8);
    expect(f.hoop!.hz).toBeLessThanOrEqual(2.2);
    for (const k of ['hold', 'windup', 'spin', 'steady', 'armsUp', 'catch']) expect(f.phases?.[k], k).toBeDefined();
    expect((c as { held?: { object: string }[] }).held?.some((h) => h.object === 'hoop')).toBe(true);
    expect(c.durationMs).toBeLessThanOrEqual(12000);
    const m = partyMetrics(c, hula)!;
    expect(m.hoopHz).toBeGreaterThanOrEqual(1.7);
    expect(m.hoopHz).toBeLessThanOrEqual(2.3);
    expect(m.revs).toBeGreaterThanOrEqual(11);
    expect(m.hoopDropCm).toBeLessThanOrEqual(3);
    expect(Math.abs(m.hoopGapCm)).toBeLessThanOrEqual(1);
    expect(m.pelvisCm).toBeGreaterThanOrEqual(2);
    expect(Math.abs(m.pelvisHz - m.hoopHz)).toBeLessThanOrEqual(0.2);
    expect(m.armsUpPct).toBeGreaterThanOrEqual(70);
    judged(m);
  });
});

describe('the floss', () => {
  it('swings straight arms side to side on the beat, one in front and one behind, the hips the other way', () => {
    const c = clipOf(floss);
    const f = mlbOfClip(c)!;
    expect(f.kind).toBe('floss');
    expect(f.bpm!).toBeGreaterThanOrEqual(112);
    expect(f.bpm!).toBeLessThanOrEqual(120);
    expect(f.counts!.length).toBe(16);
    expect(c.durationMs).toBeLessThanOrEqual(12000);
    const m = partyMetrics(c, floss)!;
    expect(m.swings).toBeGreaterThanOrEqual(14);
    expect(m.swingBpm).toBeGreaterThanOrEqual(105);
    expect(m.swingBpm).toBeLessThanOrEqual(125);
    expect(m.frontBackPct).toBeGreaterThanOrEqual(90);
    expect(m.alternatePct).toBeGreaterThanOrEqual(90);
    expect(m.counterPct).toBeGreaterThanOrEqual(90);
    expect(m.hipCm).toBeGreaterThanOrEqual(10);
    expect(m.elbowDeg).toBeGreaterThanOrEqual(160);
    judged(m);
  });
});

describe('salsa', () => {
  it('dances the basic on 1-2-3, 5-6-7 with the pauses on 4 and 8, the Cuban hip, and two cross-body leads back to the front', () => {
    const c = clipOf(salsa);
    const f = mlbOfClip(c)!;
    expect(f.kind).toBe('salsa');
    expect(f.bpm!).toBeGreaterThanOrEqual(176);
    expect(f.bpm!).toBeLessThanOrEqual(188);
    expect(f.steps!.length).toBe(18);
    expect(f.turns).toEqual([180, 360]);
    for (const k of ['basic', 'cbl', 'finish']) expect(f.phases?.[k], k).toBeDefined();
    expect(c.durationMs).toBeLessThanOrEqual(12000);
    const m = partyMetrics(c, salsa)!;
    expect(m.groups).toBeGreaterThanOrEqual(5);
    expect(m.pauseRatio).toBeGreaterThanOrEqual(1.7);
    expect(m.pauseRatio).toBeLessThanOrEqual(2.3);
    expect(m.bpm).toBeGreaterThanOrEqual(165);
    expect(m.bpm).toBeLessThanOrEqual(200);
    expect(m.breakCm).toBeGreaterThanOrEqual(15);
    expect(m.hipRollDeg).toBeGreaterThanOrEqual(6);
    expect(Math.abs(m.turnDeg - 360)).toBeLessThanOrEqual(10);
    judged(m);
  });
});
