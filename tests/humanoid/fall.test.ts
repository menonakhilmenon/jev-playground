// Falls and get-ups (src/humanoid/fall.ts, docs/fall.md): a fall prompt trips / slips / faints, the body tips off its
// feet, the hands go out, it lands on knees + hands (forward) or seat + hands (backward), lies on the floor, and
// a get-up goes through hands and knees / a half kneel to a balanced stand. "get up off the floor" starts lying.
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { compileClip, sampleClip } from '../../src/humanoid';
import { sampleTrace } from '../../src/humanoid/sample';
import { FALL_STAGING, fallRunOf, namesFall, surfaceClearance } from '../../src/humanoid/fall';
import { fallPart } from '../../src/humanoid/direct/selfcorrect';
import { recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge';
import { FOOT_HEEL, FOOT_TOE, fkFull } from '../../src/humanoid/skeleton';
import { type SequenceDecision } from '../../src/humanoid/types';

function dec(prompt: string, beats: { action: string; legs: string; spine?: string; root?: string; arms?: string }[]): SequenceDecision {
  return {
    prompt,
    plan: { prompt, beats: beats.map((b, i) => ({ index: i, phrase: b.action })), source: 'llm', script: { character: { emotion: 'neutral', energy: 0.4, style: '', archetype: '', adjectives: [] }, beats: beats.map((b) => ({ action: b.action, body: {} })) } },
    beats: beats.map((b, i) => ({ beatIndex: i, poses: { head: 'neutral', spine: b.spine ?? 'lean_forward', left_arm: b.arms ?? 'reach_forward', right_arm: b.arms ?? 'reach_forward', legs: b.legs }, root: b.root ?? 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'long', confidence: 0.7 })),
    source: 'llm', confidence: 0.7, latencyMs: 0, costUsd: 0, inputTokens: 0, escalated: false,
  } as unknown as SequenceDecision;
}

function trace(d: SequenceDecision) {
  const clip = compileClip(d);
  const out = [];
  for (let t = 0; t <= clip.durationMs; t += 1000 / 30) {
    const s = sampleClip(clip, t);
    const f = fkFull(s.joints, s.root);
    const pt = (side: 'l' | 'r', v: readonly number[]) => new Vector3(...v).applyQuaternion(f.rot[`${side}_ankle`]).add(f.pos[`${side}_ankle`]);
    out.push({ t, s, f, P: f.pos, c: surfaceClearance(f), heel: { l: pt('l', FOOT_HEEL), r: pt('r', FOOT_HEEL) }, toe: { l: pt('l', FOOT_TOE), r: pt('r', FOOT_TOE) } });
  }
  return { clip, out };
}
type T = ReturnType<typeof trace>['out'][number];
const down = (x: T, p: 'knee' | 'hand' | 'pelvis') => x.c.by[p] < 0.025;
const standing = (x: T) => x.P.hips.y > 0.85 && (['l', 'r'] as const).every((s) => x.heel[s].y < 0.02 && x.toe[s].y < 0.02);

const FALL_DOWN = dec('fall down and get back up', [
  { action: 'loses balance and falls to the floor', legs: 'crouch' },
  { action: 'lies there for a moment', legs: 'sit' },
  { action: 'pushes up and gets back on the feet', legs: 'stand', spine: 'upright' },
]);

describe('falls: words', () => {
  it('fall prompts are staged; stumbles, sits, kneels, "fall asleep" and "fall into a chair" are not', () => {
    for (const p of ['fall down and get back up', 'trip and fall', 'faint', 'slip on a banana peel', 'fall backward onto the floor', 'get up off the floor', 'pass out', 'collapse to the ground'])
      expect(namesFall(p), p).toBe(true);
    for (const p of ['stumble', 'sit on the floor', 'kneel down', 'fall asleep', 'fall into a chair', 'fall to your knees', 'pick something up off the floor', 'walk forward', 'a faint smile', 'squat down', 'collapse into a chair exhausted', 'stumble and catch yourself'])
      expect(namesFall(p), p).toBe(false);
  });
  it('the run: the fall beat, the floor beat, the rise; kinds and settles', () => {
    const r = fallRunOf(FALL_DOWN)!;
    expect(r.kind).toBe('forward');
    expect(r.beats.map((b) => b.role)).toEqual(['fall', 'floor', 'rise']);
    expect(fallRunOf(dec('faint', [{ action: 'sways, then faints and collapses', legs: 'kneel_left' }]))!.kind).toBe('faint');
    const s = fallRunOf(dec('slip on a banana peel', [{ action: 'steps on a banana peel', legs: 'stand' }, { action: 'slips and falls on the back', legs: 'sit' }]))!;
    expect(s.kind).toBe('backward');
    expect(s.slip).toBe(true);
    const g = fallRunOf(dec('get up off the floor', [{ action: 'pushes up off the floor and stands', legs: 'stand' }]))!;
    expect(g.startsDown).toBe(true);
    expect(fallRunOf(dec('stumble', [{ action: 'stumbles forward', legs: 'stand' }]))).toBeUndefined();
  });
  it('self-correct keeps every part of a staged fall beat', () => {
    expect(fallPart(FALL_DOWN, 0, 'legs')).toBe(true);
    expect(fallPart(FALL_DOWN, 2, 'right_arm')).toBe(true);
    expect(fallPart(dec('sit on the floor', [{ action: 'sits down on the floor', legs: 'sit' }]), 0, 'legs')).toBe(false);
  });
});

describe('falls: the motion', () => {
  it('"fall down and get back up": tips off the feet, knees then hands, lies down, gets up through hands and knees to a balanced stand (before: a crouch / squat, never on the floor)', () => {
    expect(FALL_STAGING.on).toBe(true);
    const { clip, out } = trace(FALL_DOWN);
    expect(clip.falls?.length).toBeGreaterThan(0);
    const i0 = out.findIndex((x) => down(x, 'knee') || down(x, 'hand') || down(x, 'pelvis'));
    expect(i0).toBeGreaterThan(0);
    // the first contacts: a knee, then the hands (a protective catch), before the pelvis
    const kneeAt = out.findIndex((x) => down(x, 'knee')), handAt = out.findIndex((x) => down(x, 'hand'));
    expect(kneeAt).toBe(i0);
    expect(handAt).toBeGreaterThan(kneeAt - 1);
    expect(handAt - kneeAt).toBeLessThan(10);
    // lying: the pelvis on the floor for >= 0.7 s
    expect(out.filter((x) => x.P.hips.y < 0.25).length / 30).toBeGreaterThan(0.7);
    // gets up through hands and knees, ends standing on flat feet
    const lo = out.reduce((m, x, i) => (x.P.hips.y < out[m].P.hips.y ? i : m), 0);
    expect(out.slice(lo).some((x) => down(x, 'knee') && down(x, 'hand'))).toBe(true);
    expect(standing(out[out.length - 1])).toBe(true);
    // nothing under the floor
    expect(Math.min(...out.map((x) => x.c.min))).toBeGreaterThan(-0.01);
  });
  it('"slip on a banana peel": the feet go out, seat and hands behind land, the body ends on the floor', () => {
    const { out } = trace(dec('slip on a banana peel', [{ action: 'walks along and steps on a banana peel', legs: 'stand' }, { action: 'slips and lands hard on the back', legs: 'sit' }]));
    const handAt = out.findIndex((x) => down(x, 'hand')), seatAt = out.findIndex((x) => down(x, 'pelvis'));
    expect(seatAt).toBeGreaterThan(0);
    expect(handAt).toBeGreaterThan(0);
    expect(Math.abs(handAt - seatAt)).toBeLessThan(6);
    // the hands are behind the hips at the landing
    const at = out[seatAt];
    const yaw = (at.s.root.yaw * Math.PI) / 180;
    const fwd = (p: Vector3) => (p.x - at.P.hips.x) * Math.sin(yaw) + (p.z - at.P.hips.z) * Math.cos(yaw);
    expect(Math.max(fwd(at.P.l_wrist), fwd(at.P.r_wrist))).toBeLessThan(0.05);
    expect(out[out.length - 1].P.hips.y).toBeLessThan(0.3);
  });
  it('"get up off the floor" opens lying on the floor and ends standing (before: it opened standing)', () => {
    const { out } = trace(dec('get up off the floor', [{ action: 'pushes up off the floor and stands up', legs: 'stand', spine: 'upright' }]));
    expect(out[0].P.hips.y).toBeLessThan(0.3);
    expect(out.slice(0, 20).every((x) => x.P.hips.y < 0.3)).toBe(true);
    expect(standing(out[out.length - 1])).toBe(true);
  });
  it('the judge: a staged fall passes the hard and soft checks (balance / feet are exempt only inside the fall)', () => {
    for (const d of [FALL_DOWN, dec('faint', [{ action: 'sways, then faints and collapses', legs: 'kneel_left' }])]) {
      const clip = compileClip(d);
      const res = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d);
      const bad = res.filter((r) => !r.pass && ['floor_penetration', 'limb_through_body', 'bone_length_stability', 'balance', 'smoothness'].includes(r.name));
      expect(bad.map((r) => `${r.name}: ${r.detail}`)).toEqual([]);
    }
  });
});
