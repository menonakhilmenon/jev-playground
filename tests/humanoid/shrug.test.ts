// Shrug: shoulder elevation channel (skeleton.ts shoulderOffset, compile.ts addShoulderLift, sample.ts, rig.ts) and the
// shrug card keeping the library shrug (anchor/stage.ts). docs/shrug.md.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { sampleClip } from '../../src/humanoid/sample.js';
import { getPose } from '../../src/humanoid/poses.js';
import { OFFSETS, SHOULDER_LIFT_MAX, fkFull, restJoints, shoulderOffset } from '../../src/humanoid/skeleton.js';
import { applyPose, buildMannequin } from '../../src/humanoid/rig.js';
import { applyStyleEvents, SHRUG_EVENT_LIFT } from '../../src/humanoid/personality/events.js';
import { cardStagedParts, moveLibraryPose } from '../../src/humanoid/anchor/stage.js';
import type { BeatDecision, BodyPart, SequenceDecision } from '../../src/humanoid/types.js';
import { availableLevels, namedShrug } from '../../src/humanoid/direct/selfcorrect.js';
import { FAKE_POSES } from './direct-fixtures.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'medium', confidence: 1, ...extra,
} as BeatDecision);
const decision = (beats: BeatDecision[], plan: Record<string, unknown> = {}): SequenceDecision => ({
  prompt: 'shrug', plan: { prompt: 'shrug', beats: beats.map((b) => ({ index: b.beatIndex, phrase: 'x' })), source: 'rules', ...plan }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

describe('shoulder elevation channel', () => {
  it('shoulderOffset lifts the shoulder up (and a little toward the neck), clamped to SHOULDER_LIFT_MAX', () => {
    expect(shoulderOffset('l', 0)).toEqual(OFFSETS.l_shoulder);
    const l = shoulderOffset('l', 0.05), r = shoulderOffset('r', 0.05);
    expect(l[1]).toBeCloseTo(OFFSETS.l_shoulder[1] + 0.05, 6);
    expect(l[0]).toBeLessThan(OFFSETS.l_shoulder[0]);
    expect(r[0]).toBeGreaterThan(OFFSETS.r_shoulder[0]);
    expect(shoulderOffset('l', 1)[1]).toBeCloseTo(OFFSETS.l_shoulder[1] + SHOULDER_LIFT_MAX, 6);
    expect(shoulderOffset('l', -1)).toEqual(OFFSETS.l_shoulder);
  });

  it('the rig raises the shoulder joints (and resets them on the next pose)', () => {
    const rig = buildMannequin({ castShadow: false });
    const root = { x: 0, y: 0, z: 0, yaw: 0 };
    applyPose(rig, restJoints(), root, undefined, [0.06, 0.03]);
    const ref = fkFull(restJoints(), root).pos;
    const y = (j: 'l_shoulder' | 'r_shoulder') => { rig.joints[j].updateWorldMatrix(true, false); return rig.joints[j].matrixWorld.elements[13]; };
    expect(y('l_shoulder') - ref.l_shoulder.y).toBeCloseTo(0.06, 4);
    expect(y('r_shoulder') - ref.r_shoulder.y).toBeCloseTo(0.03, 4);
    applyPose(rig, restJoints(), root);
    expect(y('l_shoulder')).toBeCloseTo(ref.l_shoulder.y, 6);
  });

  it('the library shrug lifts its shoulder; no other arm pose does', () => {
    expect(getPose('left_arm', 'shrug')!.shoulderLift).toBeGreaterThan(0.04);
    expect(getPose('right_arm', 'shrug')!.shoulderLift).toBe(getPose('left_arm', 'shrug')!.shoulderLift);
    for (const n of ['wave', 'clap', 'point_forward', 'cross_chest', 'rest', 'beckon']) expect(getPose('left_arm', n)!.shoulderLift).toBeUndefined();
  });

  it('a shrug beat carries the lift on its pose / hold keys, not at rest and not after the return', () => {
    const clip = compileClip(decision([beat(0, { left_arm: 'shrug', right_arm: 'shrug', head: 'tilt_right' }, { returnToRest: true } as Partial<BeatDecision>)]));
    const lifted = clip.keys.filter((k) => k.shoulders);
    expect(lifted.length).toBeGreaterThan(0);
    expect(clip.keys[0].shoulders).toBeUndefined();
    expect(clip.keys[clip.keys.length - 1].shoulders).toBeUndefined();
    const k = lifted[0];
    const t = (k.tMs + lifted[lifted.length - 1].tMs) / 2;
    const s = sampleClip(clip, t);
    expect(s.shoulders![0]).toBeGreaterThan(0.04);
    expect(s.shoulders![1]).toBeGreaterThan(0.04);
    expect(sampleClip(clip, 0).shoulders).toBeUndefined();
    expect(sampleClip(clip, clip.durationMs).shoulders).toBeUndefined();
  });

  it('a one-armed shrug lifts that shoulder only; clips without a shrug carry no elevation', () => {
    const one = compileClip(decision([beat(0, { right_arm: 'shrug' })]));
    const ks = one.keys.filter((k) => k.shoulders);
    expect(ks.length).toBeGreaterThan(0);
    for (const k of ks) expect(k.shoulders![0]).toBe(0);
    for (const arms of [['wave', 'rest'], ['clap', 'clap'], ['point_forward', 'rest'], ['cross_chest', 'cross_chest']]) {
      const c = compileClip(decision([beat(0, { left_arm: arms[0], right_arm: arms[1] })]));
      expect(c.keys.some((k) => k.shoulders)).toBe(false);
      for (let t = 0; t <= c.durationMs; t += 200) expect(sampleClip(c, t).shoulders).toBeUndefined();
    }
  });

  it('a personality shrug event lifts both shoulders with its pulse', () => {
    const j = restJoints();
    const root = { x: 0, y: 0, z: 0, yaw: 0 };
    const ev = { kind: 'shrug' as const, tMs: 0, durMs: 700, amp: 1, side: 1 as const };
    const mid = applyStyleEvents(j, root, { events: [ev] } as never, 390);
    expect(mid.shoulders![0]).toBeGreaterThan(SHRUG_EVENT_LIFT * 0.5);
    expect(applyStyleEvents(j, root, { events: [ev] } as never, 900).shoulders).toBeUndefined();
  });
});

describe('shrug card keeps the library shrug', () => {
  const card = JSON.parse(readFileSync('data/anchor/cards/shrug.json', 'utf8'));
  it('moveLibraryPose finds the library pose made for the move, on the parts that have one', () => {
    expect(moveLibraryPose(card, 'shrug', 'left_arm')).toBe('shrug');
    expect(moveLibraryPose(card, 'shrug', 'right_arm')).toBe('shrug');
    expect(moveLibraryPose(card, 'shrug', 'legs')).toBeUndefined();
    expect(moveLibraryPose({ id: 'ymca', name: 'YMCA' }, 'Y', 'left_arm')).toBeUndefined();
  });
  it('a library shrug on a shrug-card beat counts as card-staged (self-correct leaves it)', () => {
    const d = decision([beat(0, { left_arm: 'shrug', right_arm: 'shrug', spine: 'slump' })], { anchor: { card, beats: [{ key: 'shrug' }] } });
    expect(cardStagedParts(d, 0)).toEqual(['left_arm', 'right_arm']);
    const noCard = decision([beat(0, { left_arm: 'shrug', right_arm: 'shrug' })]);
    expect(cardStagedParts(noCard, 0)).toEqual([]);
  });
});

describe('a shrug keeps the trunk upright (shrug.ts uprightShrugDecision)', () => {
  const chestPitch = (d: SequenceDecision) => {
    const clip = compileClip(d);
    const lifted = clip.keys.filter((k) => k.shoulders && k.shoulders[0] > 0.03);
    const t = (lifted[0].tMs + lifted[lifted.length - 1].tMs) / 2;
    const s = sampleClip(clip, t);
    const f = fkFull(s.joints, s.root);
    // the chest's forward axis below level (deg, + = hunched forward)
    const z = f.rot.chest.clone();
    const fwd = { x: 2 * (z.x * z.z + z.w * z.y), y: 2 * (z.y * z.z - z.w * z.x), z: 1 - 2 * (z.x * z.x + z.y * z.y) };
    return Math.asin(-fwd.y) * 180 / Math.PI;
  };
  const withPlan = (spine: string, phrase: string, emotion = 'uncertain') => {
    const d = decision([beat(0, { left_arm: 'shrug', right_arm: 'shrug', spine })]);
    (d.plan.beats[0] as { phrase: string; emotion?: string }).phrase = phrase;
    (d.plan.beats[0] as { phrase: string; emotion?: string }).emotion = emotion;
    return d;
  };
  it('the router\'s slump under a shrug no longer folds the chest forward', () => {
    const slumped = chestPitch(withPlan('slump', 'shrugs once, lifting both shoulders'));
    const upright = chestPitch(withPlan('upright', 'shrugs once, lifting both shoulders'));
    expect(slumped).toBeLessThan(5);
    expect(Math.abs(slumped - upright)).toBeLessThan(1);
  });
  it('a sad / slumped shrug the beat asks for keeps its hunch', () => {
    expect(chestPitch(withPlan('slump', 'shrugs, defeated', 'sad'))).toBeGreaterThan(8);
    expect(chestPitch(withPlan('slump', 'slumps and shrugs'))).toBeGreaterThan(8);
  });
  it('a shrug\'s lean_back plays small ("lean back a little"), a big lean the words ask for stays', () => {
    const small = chestPitch(withPlan('lean_back', 'shrugs, I don\'t know'));
    const full = chestPitch(withPlan('lean_back', 'shrugs and leans way back'));
    expect(small).toBeGreaterThan(-14);
    expect(small).toBeLessThan(-4);
    expect(full).toBeLessThan(-18);
  });
  it('no key of a shrug beat carries the slump\'s chest flexion', () => {
    const s = decision([beat(0, { left_arm: 'shrug', right_arm: 'shrug', spine: 'slump' })]);
    expect(compileClip(s).keys.some((k) => Math.abs(k.joints.chest[0]) > 8)).toBe(false);
  });
});

describe('self-correct keeps a shrug the words name (selfcorrect.ts namedShrug)', () => {
  const d = (phrase: string, left = 'shrug') => {
    const x = decision([beat(0, { left_arm: left, right_arm: 'shrug' })]);
    (x.plan.beats[0] as { phrase: string }).phrase = phrase;
    return x;
  };
  it('"I don\'t know" / "shrugs" with the library shrug: protected (script or keep only)', () => {
    expect(namedShrug(d('I don\'t know'), 0, 'left_arm', FAKE_POSES)).toBe(true);
    expect(namedShrug(d('shrugs once, palms up'), 0, 'right_arm', FAKE_POSES)).toBe(true);
    expect(availableLevels({ part: 'left_arm', kind: 'part' } as never, {}, undefined, { allowReference: false, allowScript: false, allowCycle: true, libraryLeft: 5, cardStaged: true })).toEqual(['keep']);
  });
  it('another pick, another part, or words that do not name a shrug: free', () => {
    expect(namedShrug(d('I don\'t know', 'beckon'), 0, 'left_arm', FAKE_POSES)).toBe(false);
    expect(namedShrug(d('opens the arms, palms up'), 0, 'left_arm', FAKE_POSES)).toBe(false);
    expect(namedShrug(d('shrugs'), 0, 'spine', FAKE_POSES)).toBe(false);
  });
});
