// Panic, crying and sneezing (react.ts kinds panic / cry / sneeze, planRun; compile.ts reactSegment; checks.ts hopAt
// dynSpan, inSwingFast clip.react fast). docs/emote.md.
// With HUMANOID_PANIC=0 / HUMANOID_CRY=0 / HUMANOID_SNEEZE=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { CRY_STAGING, PANIC_STAGING, SNEEZE_STAGING, reactOf, reactRunOf } from '../../src/humanoid/react.js';
import { emoteMetrics } from '../../scripts/emote-metrics.js';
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
// the router's picks in the UI-path runs (out/emote/before, seed 8601)
const panicD = (p: string) => decision(p, [
  beat(0, { head: 'shake', spine: 'lean_forward', left_arm: 'shrug', right_arm: 'shrug', legs: 'crouch' }, t(600, 200)),
  beat(1, { head: 'shake', spine: 'lean_forward', left_arm: 'swing_forward', right_arm: 'reach_forward', legs: 'march' }, { ...t(900, 0), root: 'step_forward' }),
  beat(2, { head: 'look_right', spine: 'twist_right', legs: 'step_right_forward' }, { ...t(700, 0), root: 'turn_right' }),
], ['jerks into a panic', 'runs two quick steps forward', 'whirls a quarter turn to the right']);
const cryD = (p: string) => decision(p, [
  beat(0, { head: 'look_down', spine: 'slump', left_arm: 'cross_chest', right_arm: 'cover_face' }, t(1400, 500)),
  beat(1, { head: 'look_right', spine: 'slump', left_arm: 'cross_chest', right_arm: 'cover_face' }, t(1300, 800)),
], ['hunches and quietly sobs', 'wipes away tears with the right hand']);
const sneezeD = (p: string) => decision(p, [
  beat(0, { head: 'look_down', spine: 'lean_forward', right_arm: 'hand_to_mouth' }, t(700, 300)),
  beat(1, { head: 'look_down', spine: 'lean_forward', left_arm: 'cross_chest', right_arm: 'cover_face' }, t(600, 700)),
], ['feels a sneeze coming', 'sneezes sharply into the right hand']);

const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
const judged = (m: { tier1: string; smooth: string; balance: string; grounded: string; sliding: string; timing: string; durS: number }) => {
  expect(m.tier1).toBe('pass');
  for (const k of ['smooth', 'balance', 'grounded', 'sliding', 'timing'] as const) expect(m[k], k).toBe('pass');
  expect(m.durS).toBeLessThanOrEqual(15);
};

describe('panic / cry / sneeze words', () => {
  it('names the panic, the cry and the sneeze (sob, sudden, elbow, big); leaves look-alikes alone', () => {
    for (const p of ['panic and run around in circles', 'panic', 'run around in a panic', 'freak out', 'panicking', 'run around like a headless chicken'])
      expect(reactOf(p)?.kind, p).toBe('panic');
    for (const p of ['cry and wipe away tears', 'cry', 'sob', 'burst into tears', 'weep', 'wipe away tears', 'cry hysterically'])
      expect(reactOf(p)?.kind, p).toBe('cry');
    for (const p of ['sneeze', 'sneeze into your elbow', 'a big sneeze', 'achoo'])
      expect(reactOf(p)?.kind, p).toBe('sneeze');
    expect(reactOf('sob')?.sob).toBe(true);
    expect(reactOf('burst into tears')?.sudden).toBe(true);
    expect(reactOf('cry')?.sudden).toBeFalsy();
    expect(reactOf('sneeze into your elbow')?.elbow).toBe(true);
    expect(reactOf('sneeze into your left elbow')).toMatchObject({ elbow: true, side: 'l' });
    expect(reactOf('a big sneeze')?.big).toBe(true);
    // crying with laughter is the laugh
    expect(reactOf('cry with laughter')?.kind).toBe('laugh');
    expect(reactOf('laugh until you cry')?.kind).toBe('laugh');
    for (const p of ['panic room', 'panic attack symptoms', 'have a panic attack', "don't panic", 'do not panic', "stay calm and don't panic", 'panic button',
      'freak out about the email', 'walk in a panic', 'run away in a panic', 'sit and panic',
      'cry for help', 'a battle cry', 'crying shame', 'a far cry', 'cry wolf', 'crybaby', 'sob story', 'tears of joy', 'cry and walk away', 'sit and cry',
      'sneeze guard', 'nothing to sneeze at', 'sneeze and walk away'])
      expect(reactOf(p), p).toBeUndefined();
  });

  it('the switches turn each off', () => {
    for (const [p, sw] of [['panic', PANIC_STAGING], ['cry', CRY_STAGING], ['sneeze', SNEEZE_STAGING]] as const) {
      const was = sw.on;
      sw.on = false;
      try { expect(reactOf(p), p).toBeUndefined(); } finally { sw.on = was; }
    }
    expect(reactRunOf(panicD('panic and run around in circles'))?.spec.kind).toBe('panic');
  });
});

describe('panic / cry / sneeze clips', () => {
  it('panic: a run round a loop with two reversals, flights, the hands up, wild looks, then hands on the knees; passes the judge', () => {
    const m = emoteMetrics(clipOf(panicD('panic and run around in circles')), panicD('panic and run around in circles'))!;
    expect(m.kind).toBe('panic');
    judged(m);
    expect(m.speed).toBeGreaterThanOrEqual(2);
    expect(m.speed).toBeLessThanOrEqual(3.5);
    expect(m.radius).toBeGreaterThanOrEqual(1.5);
    expect(m.radius).toBeLessThanOrEqual(2.5);
    expect(m.revs).toBeGreaterThanOrEqual(2);
    expect(m.flights).toBeGreaterThanOrEqual(10);
    expect(m.handsUp).toBeGreaterThanOrEqual(80);
    expect(m.looks).toBeGreaterThanOrEqual(8);
    expect(m.kneesMs).toBeGreaterThanOrEqual(1500);
  });

  it('cry: slumped and bowed, sobs at ~1.0-1.4 Hz, the hands to the eyes, two wipes under each eye, nothing in the head; passes the judge', () => {
    for (const p of ['cry and wipe away tears', 'burst into tears']) {
      const m = emoteMetrics(clipOf(cryD(p)), cryD(p))!;
      expect(m.kind, p).toBe('cry');
      judged(m);
      expect(m.bow).toBeGreaterThanOrEqual(15);
      expect(m.sobs).toBeGreaterThanOrEqual(7);
      expect(m.sobHz).toBeGreaterThanOrEqual(0.9);
      expect(m.sobHz).toBeLessThanOrEqual(1.5);
      expect(m.eyesMs).toBeGreaterThanOrEqual(3000);
      expect(m.wipes).toBe('2+2');
      expect(m.penCm).toBeLessThanOrEqual(1);
    }
  });

  it('sneeze: the wind-up with hitches, the snap forward, the hand (or the elbow) over the nose, a shake; passes the judge', () => {
    for (const p of ['sneeze', 'sneeze into your elbow', 'a big sneeze']) {
      const m = emoteMetrics(clipOf(sneezeD(p)), sneezeD(p))!;
      expect(m.kind, p).toBe('sneeze');
      judged(m);
      expect(m.backDeg, p).toBeGreaterThanOrEqual(10);
      expect(m.rises, p).toBeGreaterThanOrEqual(2);
      expect(m.snapMs, p).toBeLessThanOrEqual(200);
      expect(m.noseCm, p).toBeLessThanOrEqual(6);
      expect(m.penCm, p).toBeLessThanOrEqual(1);
    }
  });

  it('a plain run and the other reactions are untouched', () => {
    expect(reactOf('run around in circles')?.kind).toBeUndefined();
    expect(reactOf('laugh')?.kind).toBe('laugh');
    expect(reactOf('get scared and jump back')?.kind).toBe('startle');
  });
});
