// Judge meta-benchmark (improvement #10): known-answer transforms, scoring, video-judge plumbing, combined judge.
// No network: API answers are mocked.
import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import type { HumanoidClip } from '../../src/humanoid/types.js';
import { compileClip, compileClipDetailed } from '../../src/humanoid/compile.js';
import { sampleClip, sampleTrace } from '../../src/humanoid/sample.js';
import { DEMO_DECISIONS } from '../../src/humanoid/demo.js';
import {
  bakeClip, dropBeatDecision, fastClip, footSlideClip, frozenClip, jitterClip, lockstepClip, posedKeysClip, slowClip, swapArmsClip, teleportClip, trimClip, wrongPoseDecision, wrongPoseFor,
} from '../../src/humanoid/judge/degrade.js';
import { accuracy, coin, judgeAccuracy, scalarVerdict, type BenchPair } from '../../src/humanoid/judge/bench.js';
import { combinedScore, COMBINED_GATE_CAP } from '../../src/humanoid/judge/combined.js';
import { HARD_FAIL_CAP } from '../../src/judge/reward.js';
import { combineOrders, firstPositionRate, mapVideoAbsolute, videoAbsolute, videoAbsoluteQuestions } from '../../src/humanoid/videojudge/judge.js';
import { evidenceBoard, motionTrailsSvg, speedPlotSvg, stripTimes } from '../../src/humanoid/videojudge/evidence.js';
import { denseTrace } from '../../src/humanoid/realism/augment.js';
import type { DecisionsResult } from '../../src/decide/client.js';

const D = DEMO_DECISIONS['wave-then-sit'];
const CLIP: HumanoidClip = compileClip(D);
const BAKED = bakeClip(CLIP);
const maxJointDiff = (a: HumanoidClip, b: HumanoidClip, t: number) => {
  const sa = sampleClip(a, t), sb = sampleClip(b, t);
  return Math.max(...Object.keys(sa.joints).flatMap((j) => [0, 1, 2].map((k) => Math.abs(sa.joints[j as keyof typeof sa.joints][k] - sb.joints[j as keyof typeof sb.joints][k]))));
};

describe('degrade: known-answer transforms', () => {
  it('bakeClip folds the sampler layers into 30 fps keys and samples like the source', () => {
    expect(BAKED.keys[1].tMs).toBe(33);
    expect(BAKED.durationMs).toBe(CLIP.durationMs);
    for (const t of [0, 400, 1234, CLIP.durationMs * 0.7]) expect(maxJointDiff(BAKED, CLIP, Math.round(t / 33.333) * 33.333)).toBeLessThan(1.5);
  });
  it('trimClip re-bases a window', () => {
    const w = trimClip(BAKED, 500, 1500);
    expect(w.keys[0].tMs).toBe(0);
    expect(w.durationMs).toBeGreaterThan(950);
    expect(w.durationMs).toBeLessThanOrEqual(1000);
  });
  it('jitter changes inner keys only, deterministically', () => {
    const a = jitterClip(BAKED, 3, 7), b = jitterClip(BAKED, 3, 7);
    expect(a.keys[5].joints.l_elbow).toEqual(b.keys[5].joints.l_elbow);
    expect(a.keys[5].joints.l_elbow).not.toEqual(BAKED.keys[5].joints.l_elbow);
    expect(a.keys[0].joints).toEqual(BAKED.keys[0].joints);
  });
  it('foot sliding moves the root, not the joints', () => {
    const f = footSlideClip(BAKED);
    const k = Math.floor(f.keys.length / 2);
    expect(f.keys[k].joints).toEqual(BAKED.keys[k].joints);
    expect(Math.hypot(f.keys[k].root.x - BAKED.keys[k].root.x, f.keys[k].root.z - BAKED.keys[k].root.z)).toBeGreaterThan(0.05);
  });
  it('teleport pops the root once', () => {
    const t = teleportClip(BAKED, 0.5, 0.6);
    const before = t.keys.filter((k) => k.tMs < BAKED.durationMs * 0.5);
    const after = t.keys.filter((k) => k.tMs >= BAKED.durationMs * 0.5);
    expect(before.every((k, i) => k.root.x === BAKED.keys[i].root.x)).toBe(true);
    const i0 = before.length;
    expect(Math.hypot(after[0].root.x - BAKED.keys[i0].root.x, after[0].root.z - BAKED.keys[i0].root.z)).toBeCloseTo(0.6, 3);
  });
  it('swapArms puts the right arm motion on the left arm (mirrored)', () => {
    const s = swapArmsClip(BAKED);
    const k = BAKED.keys[Math.floor(BAKED.keys.length / 3)];
    const ks = s.keys[Math.floor(BAKED.keys.length / 3)];
    expect(ks.joints.l_shoulder[0]).toBeCloseTo(k.joints.r_shoulder[0], 6);
    expect(ks.joints.spine).toEqual(k.joints.spine);
  });
  it('slow / fast / frozen / lockstep / posed keep the clip valid', () => {
    expect(slowClip(BAKED).durationMs).toBe(BAKED.durationMs * 2);
    expect(fastClip(BAKED).durationMs).toBeLessThanOrEqual(Math.ceil(BAKED.durationMs / 2) + 1);
    expect(frozenClip(BAKED, 3).durationMs).toBeGreaterThan(BAKED.durationMs);
    for (const c of [lockstepClip(BAKED, 3), posedKeysClip(BAKED, 3)]) {
      expect(c.keys.length).toBeGreaterThan(2);
      expect(sampleTrace(c, 20).samples.every((s) => Number.isFinite(s.world.head[1]))).toBe(true);
    }
  });
  it('wrongPoseFor replaces gestures and leaves rest alone', () => {
    expect(wrongPoseFor('right_arm', 'wave')).toBe('cross_chest');
    expect(wrongPoseFor('left_arm', 'hand_on_hip')).toBe('raise_overhead');
    expect(wrongPoseFor('right_arm', 'rest')).toBeUndefined();
    expect(wrongPoseFor('legs', 'sit')).toBe('stand');
  });
  it('wrongPoseDecision and dropBeatDecision compile', () => {
    const w = wrongPoseDecision(D)!;
    expect(w).toBeDefined();
    expect(JSON.stringify(w.beats.map((b) => b.poses))).not.toBe(JSON.stringify(D.beats.map((b) => b.poses)));
    expect(compileClip(w).durationMs).toBeGreaterThan(0);
    const d2 = dropBeatDecision(D, 0)!;
    expect(d2.beats.length).toBe(D.beats.length - 1);
    expect(d2.beats.map((b) => b.beatIndex)).toEqual(d2.beats.map((_, i) => i));
    expect(compileClipDetailed(d2).clip.durationMs).toBeLessThan(CLIP.durationMs);
    expect(dropBeatDecision({ ...D, beats: D.beats.slice(0, 1), plan: { ...D.plan, beats: D.plan.beats.slice(0, 1) } }, 0)).toBeUndefined();
  });
});

describe('bench scoring', () => {
  it('scalarVerdict and ties', () => {
    expect(scalarVerdict(0.6, 0.4)).toBe('a');
    expect(scalarVerdict(0.4, 0.6)).toBe('b');
    expect(scalarVerdict(0.5, 0.5 + 1e-12)).toBe('tie');
    expect(scalarVerdict(undefined, 0.5)).toBeUndefined();
  });
  it('accuracy counts a tie as half', () => {
    const a = accuracy([{ v: 'a', expected: 'a' }, { v: 'tie', expected: 'a' }, { v: 'b', expected: 'a' }, { v: 'a', expected: 'a' }]);
    expect(a.acc).toBeCloseTo(0.625, 6);
    expect(a.ties).toBe(1);
    expect(a.wrong).toBe(1);
  });
  it('judgeAccuracy reports categories, axes and a macro mean', () => {
    const pairs: BenchPair[] = [
      { id: '1', cat: 'a', sub: 'x', prompt: 'p', a: 'u', b: 'v', expected: 'a', axis: 'natural' },
      { id: '2', cat: 'b', sub: 'y', prompt: 'p', a: 'u', b: 'v', expected: 'b', axis: 'prompt' },
      { id: '3', cat: 'b', sub: 'y', prompt: 'p', a: 'u', b: 'v', expected: 'b', axis: 'prompt' },
    ];
    const r = judgeAccuracy(pairs, { 1: 'a', 2: 'a', 3: 'b' });
    expect(r.byCat.a.acc).toBe(1);
    expect(r.byCat.b.acc).toBe(0.5);
    expect(r.macro).toBeCloseTo(0.75, 6);
    expect(r.byAxis.prompt.n).toBe(2);
  });
  it('coin is roughly balanced (a/b placement is not a cue)', () => {
    const n = Array.from({ length: 400 }, (_, i) => coin(`pair-${i}`)).filter(Boolean).length;
    expect(n).toBeGreaterThan(160);
    expect(n).toBeLessThan(240);
  });
});

describe('video judge plumbing', () => {
  it('combineOrders maps both presentation orders, inconsistent = tie', () => {
    const v = combineOrders({ natural: '1', overall: '2', ease: 'tie' }, { natural: '2', overall: '2', ease: 'tie' }, ['natural', 'overall', 'ease']);
    expect(v).toEqual({ natural: 'a', overall: 'tie', ease: 'tie' });
  });
  it('firstPositionRate measures position bias', () => {
    expect(firstPositionRate([{ a: '1', b: '1' }, { a: '2', b: 'tie' }], ['a', 'b']).rate).toBeCloseTo(2 / 3, 6);
  });
  it('mapVideoAbsolute uses the expected level of score answers', () => {
    const r = mapVideoAbsolute({
      natural: { type: 'score', name: 'natural', score: 0.5, confidence: 1, probabilities: [{ value: 0, label: '1', probability: 0.5 }, { value: 1, label: '5', probability: 0.5 }] },
      prompt: { type: 'score', name: 'prompt', score: 1, confidence: 1, probabilities: [{ value: 1, label: '5', probability: 1 }] },
      matches: { type: 'predicate', name: 'matches', probability: 0.6 },
      mocap: { type: 'predicate', name: 'mocap', probability: 0.2 },
    });
    expect(r.scores.natural).toBeCloseTo(0.5, 6);
    expect(r.intent).toBeCloseTo(0.8, 6);
    expect(r.motion).toBeCloseTo((0.5 + 0.5 + 0.2) / 3, 6);
  });
  it('videoAbsolute sends the board and the questions', async () => {
    let seen: { images?: unknown[]; questions: unknown[] } | undefined;
    const callFn = (async (req: { images?: unknown[]; questions: unknown[] }) => { seen = req; return { byName: { matches: { type: 'predicate', name: 'matches', probability: 0.9 } }, costUsd: 0.0004, latencyMs: 5, model: 'm' } as unknown as DecisionsResult; }) as never;
    const r = await videoAbsolute('Waves hello', Buffer.from('png'), { callFn });
    expect(seen?.images?.length).toBe(1);
    expect(seen?.questions.length).toBe(videoAbsoluteQuestions('Waves hello').length);
    expect(r.intent).toBeCloseTo(0.9, 6);
  });
  it('evidence panels render from a trace alone (no browser), with no beat or clip labels', async () => {
    const tr = denseTrace(BAKED);
    const trails = motionTrailsSvg(tr);
    const speeds = speedPlotSvg(tr);
    for (const s of [trails, speeds]) { expect(s).toContain('<svg'); expect(s).not.toMatch(/beat|hclip|wave-then-sit/); }
    expect(stripTimes(1000, 5)).toEqual([0, 250, 500, 750, 1000]);
    const board = await evidenceBoard(BAKED, tr, { frontFrames: 6, sideFrames: 3 });
    const meta = await sharp(board.png).metadata();
    expect(board.source).toBe('stick');
    expect(meta.width).toBe(1200);
    expect(meta.height).toBeGreaterThan(900);
  }, 30_000);
});

describe('combined judge', () => {
  const good = { tier1: 1, matchesPrompt: 0.9, videoIntent: 0.8, videoMotion: 0.7, realismLogit: 2 };
  it('scores in 0..1 and rises with realism and intent', () => {
    const a = combinedScore(good).score;
    expect(a).toBeGreaterThan(0.5);
    expect(combinedScore({ ...good, realismLogit: -8 }).score).toBeLessThan(a);
    expect(combinedScore({ ...good, matchesPrompt: 0.6, videoIntent: 0.6 }).score).toBeLessThan(a);
  });
  it('gates a clip that misses the request and caps hard fails', () => {
    expect(combinedScore({ ...good, matchesPrompt: 0.1, videoIntent: 0.1 }).score).toBeLessThanOrEqual(COMBINED_GATE_CAP);
    expect(combinedScore({ ...good, matchesPrompt: 0.1, videoIntent: 0.1 }).gated).toBe(true);
    expect(combinedScore({ ...good, hardFail: true }).score).toBeLessThanOrEqual(HARD_FAIL_CAP);
  });
  it('degrades to the free parts', () => {
    const r = combinedScore({ tier1: 1, realismLogit: 0 });
    expect(r.intent).toBeUndefined();
    expect(Number.isFinite(r.score)).toBe(true);
    expect(combinedScore({}).score).toBe(0);
  });
});
