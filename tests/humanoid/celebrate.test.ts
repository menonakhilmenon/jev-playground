// A knee slide, the limbo and the dab (celebrate.ts kneeSlideProg / limboProg / dabProg on floorwall.ts's run,
// compile.ts flwSegment, checks.ts flwIn air / toe + flwToeSupport, props.ts grass_pitch / limbo_bar). docs/celebrate.md.
// With HUMANOID_KNEESLIDE=0 / HUMANOID_LIMBO=0 / HUMANOID_DAB=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { flwOf, flwRunOf, type ClipFlw } from '../../src/humanoid/floorwall.js';
import { DAB_STAGING, KNEESLIDE_STAGING, LIMBO_STAGING } from '../../src/humanoid/celebrate.js';
import { flwPart } from '../../src/humanoid/direct/selfcorrect.js';
import { celebrateMetrics } from '../../scripts/celebrate-metrics.js';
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

// the planner's kind of beats in the UI-path runs (out/celebrate/before, seed 8101; its own pose names swapped for stock ones)
const knee = (prompt: string) => decision(prompt, [
  beat(0, { spine: 'lean_forward' }, { ...t(900, 450), root: 'step_forward' }),
  beat(1, { spine: 'lean_back', left_arm: 'arm_out_side', right_arm: 'arm_out_side', legs: 'kneel' }, { ...t(400, 450), root: 'step_forward' }),
  beat(2, { head: 'look_up', spine: 'proud_chest', left_arm: 'arm_out_side', right_arm: 'arm_out_side', legs: 'kneel_left' }, { ...t(1500, 450), root: 'step_forward' }),
  beat(3, { head: 'look_up', spine: 'proud_chest', left_arm: 'arm_out_side', right_arm: 'arm_out_side', legs: 'kneel' }, t(600, 1000)),
], ['runs forward', 'drops onto both knees as the arms open', 'glides forward on both knees with arms spread wide', 'comes to a stop in a wide kneeling victory pose']);
const limbo = (prompt: string) => decision(prompt, [
  beat(0, { spine: 'lean_back', left_arm: 'arm_out_side', right_arm: 'arm_out_side' }, t(600, 450)),
  beat(1, { head: 'look_up', spine: 'lean_back', left_arm: 'arm_out_side', right_arm: 'arm_out_side', legs: 'crouch' }, t(600, 450)),
  beat(2, { head: 'look_up', spine: 'lean_back', left_arm: 'arm_out_side', right_arm: 'arm_out_side', legs: 'crouch' }, { ...t(600, 3000), root: 'step_forward' }),
  beat(3, {}, t(600, 450)),
], ['approaches the bar with arms spread', 'sinks backward', 'shuffles low beneath the bar', 'clears the bar and rises to standing']);
const dab = (prompt: string) => decision(prompt, [
  beat(0, { head: 'look_left', spine: 'side_bend_left', left_arm: 'cover_face', right_arm: 'arm_out_side', legs: 'stand_wide' }, t(600, 1000)),
], ['snaps into a left dab']);
const flwOfClip = (c: HumanoidClip) => (c as { floorwall?: ClipFlw[] }).floorwall?.[0];
const seatsOf = (c: HumanoidClip) => ((c as { seats?: { kind: string }[] }).seats ?? []).map((s) => s.kind);
const judged = (m: { tier1: string; smooth: string; balance: string; grounded: string; sliding: string; timing: string }) => {
  expect(m.tier1).toBe('pass');
  for (const k of ['smooth', 'balance', 'grounded', 'sliding', 'timing'] as const) expect(m[k], k).toBe('pass');
};

describe('celebration words', () => {
  it('names the knee slide (and its arms), the limbo and the dab (its side and count)', () => {
    for (const p of ['knee slide celebration', 'do a knee slide', 'slide on your knees', 'celebrate a goal with a knee slide', 'knee-slide across the grass', 'get on your knees and slide'])
      expect(flwOf(p)?.kind, p).toBe('kneeslide');
    expect(flwOf('do a knee slide with fist pumps')?.variant).toBe('fists');
    expect(flwOf('knee slide with arms wide')?.variant).toBe('wide');
    for (const p of ['do the limbo', 'limbo under a bar', 'how low can you go', 'limbo', 'do the limbo dance', 'go under the limbo stick'])
      expect(flwOf(p)?.kind, p).toBe('limbo');
    for (const p of ['do the dab', 'dab', 'hit a dab', 'dab dance move', 'throw a dab', 'celebrate with a dab', 'dab on them'])
      expect(flwOf(p)?.kind, p).toBe('dab');
    expect(flwOf('dab twice')?.variant).toBe('2');
    expect(flwOf('dab to the left')?.variant).toBe('l');
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['dab some paint', 'dab your eyes with a tissue', 'dab on perfume', 'dab rig', 'dab of glue', 'dab away the tears', 'a dab hand at cooking', 'dabble in painting',
      'limbo state', 'stuck in limbo', 'the souls in limbo', 'play limbo the video game', 'a slide at the playground', 'go down a slide', 'slide into home plate', 'baseball slide',
      'knee injury', 'kneel down', 'get on your knees', 'slide across the floor', 'watch a knee slide replay', 'run and dab', 'dab while walking', 'do the limbo while sitting'])
      expect(['kneeslide', 'limbo', 'dab'].includes(flwOf(p)?.kind ?? ''), p).toBe(false);
  });
  it('stage the whole clip; self-correct keeps every part; off = the old clip', () => {
    for (const [d, sw] of [[knee('knee slide celebration'), KNEESLIDE_STAGING], [limbo('do the limbo'), LIMBO_STAGING], [dab('do the dab'), DAB_STAGING]] as const) {
      expect(flwRunOf(d)?.beats.map((b) => b.beatIndex)).toEqual(d.beats.map((b) => b.beatIndex));
      for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(flwPart(d, 0, p)).toBe(true);
      const was = sw.on;
      sw.on = false;
      try {
        expect(flwRunOf(d)).toBeUndefined();
        expect(flwOfClip(compileClip(d))).toBeUndefined();
      } finally { sw.on = was; }
    }
  });
});

describe('a knee slide', () => {
  it('runs up, drops onto both shins, glides 1.5-3 m arched back with the arms up, roars, gets up; the judge sees the slide', () => {
    const d = knee('knee slide celebration');
    const c = compileClip(d);
    const f = flwOfClip(c)!;
    expect(f.kind).toBe('kneeslide');
    expect(seatsOf(c)).toContain('grass_pitch');
    for (const k of ['run', 'jump', 'slide', 'roar', 'up']) expect(f.cel?.win[k], k).toBeDefined();
    expect(f.floor.length).toBeGreaterThan(0);
    expect(f.air?.length).toBeGreaterThan(0);
    const m = celebrateMetrics(c, d)!;
    expect(m.runV).toBeGreaterThanOrEqual(2.5);
    expect(m.glideM).toBeGreaterThanOrEqual(1.5);
    expect(m.glideM).toBeLessThanOrEqual(3);
    expect(m.shinS).toBeGreaterThanOrEqual(1.5);
    expect(m.archDeg).toBeGreaterThanOrEqual(20);
    expect(m.headUp).toBeGreaterThanOrEqual(0.7);
    expect(m.armsUpS).toBeGreaterThanOrEqual(1);
    expect(m.standsUp).toBe(true);
    expect(m.durS).toBeLessThanOrEqual(11);
    judged(m);
  }, 120_000);
  it('fist pumps', () => {
    const d = knee('do a knee slide with fist pumps');
    const c = compileClip(d);
    expect(flwOfClip(c)?.cel?.val.arms).toBe('fists');
    judged(celebrateMetrics(c, d)!);
  }, 120_000);
});

describe('the limbo', () => {
  it('shuffles under a bar about 1 m up leaning back, never touching it, rises on the far side and celebrates; feet on the floor', () => {
    const d = limbo('do the limbo');
    const c = compileClip(d);
    const f = flwOfClip(c)!;
    expect(f.kind).toBe('limbo');
    expect(seatsOf(c)).toContain('limbo_bar');
    for (const k of ['down', 'low', 'up', 'celebrate']) expect(f.cel?.win[k], k).toBeDefined();
    expect(f.floor).toEqual([]);
    expect(f.dyn).toEqual([]);
    const m = celebrateMetrics(c, d)!;
    expect(m.passed).toBe(true);
    expect(m.barGapCm).toBeGreaterThan(2);
    expect(m.topCm).toBeLessThan(95);
    expect(m.leanDeg).toBeGreaterThanOrEqual(55);
    expect(m.faceUp).toBeGreaterThanOrEqual(0.8);
    expect(m.steps).toBeGreaterThanOrEqual(8);
    expect(m.durS).toBeLessThanOrEqual(11);
    judged(m);
  }, 120_000);
});

describe('the dab', () => {
  it('the face in one elbow crook, the other arm straight up and out the same way; side to side 3-4 times', () => {
    const d = dab('do the dab');
    const c = compileClip(d);
    expect(flwOfClip(c)?.kind).toBe('dab');
    const m = celebrateMetrics(c, d)!;
    expect(m.dabs).toBeGreaterThanOrEqual(3);
    expect(m.dabs).toBeLessThanOrEqual(4);
    expect(m.sides).toMatch(/^(lr|rl)+[lr]?$/);
    expect(m.crookCm).toBeLessThan(3);
    expect(m.elevDeg).toBeGreaterThanOrEqual(15);
    expect(m.straightDeg).toBeLessThan(15);
    expect(m.alignDeg).toBeLessThan(25);
    expect(m.durS).toBeLessThanOrEqual(11);
    judged(m);
  }, 120_000);
  it('twice to the left', () => {
    const d = dab('dab twice to the left');
    const c = compileClip(d);
    const m = celebrateMetrics(c, d)!;
    expect(m.dabs).toBe(2);
    expect(m.sides[0]).toBe('l');
    judged(m);
  }, 120_000);
});
