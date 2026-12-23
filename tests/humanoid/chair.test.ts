// Chair sits (src/humanoid/chair.ts, docs/sit.md): a sit-down prompt sits on an implied seat (pelvis ~45 cm up,
// thighs level, shins vertical, feet flat), crosses the legs when asked, and gets up again; the floor sit is untouched.
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { compileClip, sampleClip } from '../../src/humanoid';
import { CHAIR_STAGING, chairRunOf, namesChairSit } from '../../src/humanoid/chair';
import { chairPart } from '../../src/humanoid/direct/selfcorrect';
import { FOOT_HEEL, FOOT_TOE, fkFull, withinLimits } from '../../src/humanoid/skeleton';
import { JOINTS, type SequenceDecision } from '../../src/humanoid/types';

function dec(prompt: string, beats: { action: string; legs: string; root?: string; arms?: string }[]): SequenceDecision {
  return {
    prompt,
    plan: { prompt, beats: beats.map((b, i) => ({ index: i, phrase: b.action })), source: 'llm', script: { character: { emotion: 'neutral', energy: 0.4, style: '', archetype: '', adjectives: [] }, beats: beats.map((b) => ({ action: b.action, body: {} })) } },
    beats: beats.map((b, i) => ({ beatIndex: i, poses: { head: 'neutral', spine: 'lean_forward', left_arm: b.arms ?? 'reach_forward', right_arm: b.arms ?? 'reach_forward', legs: b.legs }, root: b.root ?? 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'long', confidence: 0.7 })),
    source: 'llm', confidence: 0.7, latencyMs: 0, costUsd: 0, inputTokens: 0, escalated: false,
  } as unknown as SequenceDecision;
}

function trace(d: SequenceDecision) {
  const clip = compileClip(d);
  const out = [];
  for (let t = 0; t <= clip.durationMs; t += 20) {
    const s = sampleClip(clip, t);
    const f = fkFull(s.joints, s.root);
    const pt = (side: 'l' | 'r', v: readonly number[]) => new Vector3(...v).applyQuaternion(f.rot[`${side}_ankle`]).add(f.pos[`${side}_ankle`]);
    out.push({ t, s, P: f.pos, heel: { l: pt('l', FOOT_HEEL), r: pt('r', FOOT_HEEL) }, toe: { l: pt('l', FOOT_TOE), r: pt('r', FOOT_TOE) } });
  }
  return { clip, out };
}
const seated = (x: ReturnType<typeof trace>["out"][number]) => x.P.hips.y > 0.5 && x.P.hips.y < 0.6 && (x.P.l_ankle.z + x.P.r_ankle.z) / 2 - x.P.hips.z > 0.3;

describe('chair sit: words', () => {
  it('a sit-down prompt sits on a seat; the floor, sit-ups, babysitting and moving a chair do not', () => {
    for (const p of ['sit down', 'take a seat', 'sit down on a chair and cross your legs', 'sit on a bench and wait', 'sit down then stand up', 'lean back in the chair', 'sit at a desk and type', 'plop down on the couch'])
      expect(namesChairSit(p), p).toBe(true);
    for (const p of ['sit on the floor', 'sit cross-legged', 'do sit-ups', 'babysit a toddler', 'push a heavy chair', 'stand on a chair', 'sit down on the ground', 'squat down', 'kneel down'])
      expect(namesChairSit(p), p).toBe(false);
  });
  it('the run: the sit beat (even scripted "on the floor" / a squat pick), the cross, the stand-up', () => {
    const r = chairRunOf(dec('sit down on a chair and cross your legs', [{ action: 'sits down onto an imagined chair', legs: 'squat' }, { action: 'crosses the legs neatly', legs: 'squat' }]))!;
    expect(r.beats.map((b) => b.role)).toEqual(['sit', 'seated']);
    expect(r.beats[1].cross).toEqual({ top: 'r', kind: 'knee' });
    const u = chairRunOf(dec('sit down then stand up', [{ action: 'sits down on the floor', legs: 'sit' }, { action: 'stands back up', legs: 'stand' }]))!;
    expect(u.beats.map((b) => b.role)).toEqual(['sit', 'rise']);
    // the prompt's cross with no beat naming it: the last seated beat crosses
    expect(chairRunOf(dec('sit and cross your legs', [{ action: 'sits down and crosses the legs', legs: 'squat' }]))!.beats[0].cross?.top).toBe('r');
    expect(chairRunOf(dec('sit on the floor', [{ action: 'sits down on the floor', legs: 'sit' }]))).toBeUndefined();
  });
  it('self-correct keeps the staged parts', () => {
    const d = dec('sit down on a chair and cross your legs', [{ action: 'sits down onto a chair', legs: 'squat' }, { action: 'crosses the legs', legs: 'squat' }]);
    expect(chairPart(d, 0, 'legs')).toBe(true);
    expect(chairPart(d, 1, 'right_arm')).toBe(true);
    expect(chairPart(dec('sit on the floor', [{ action: 'sits down on the floor', legs: 'sit' }]), 0, 'legs')).toBe(false);
  });
});

describe('chair sit: the motion', () => {
  it('"sit down on a chair and cross your legs": seated on a ~45 cm seat, thighs level, shins vertical, legs crossed, feet planted, a visible seat (before: a squat / kneel, never crossed)', () => {
    expect(CHAIR_STAGING.on).toBe(true);
    const { clip, out } = trace(dec('sit down on a chair and cross your legs', [{ action: 'sits down onto an imagined chair', legs: 'squat' }, { action: 'crosses the legs neatly', legs: 'squat' }]));
    expect(clip.seats?.length).toBe(1);
    expect(clip.seats![0].h).toBeCloseTo(0.44, 2);
    const hold = out.filter(seated);
    expect(hold.length * 20).toBeGreaterThan(2500);
    for (const x of hold) {
      expect(x.P.hips.y - 0.135).toBeGreaterThan(0.41);
      expect(x.P.hips.y - 0.135).toBeLessThan(0.47);
      const lo = x.P.l_knee.y <= x.P.r_knee.y ? 'l' : 'r';
      const thigh = Math.atan2(x.P[`${lo}_hip`].y - x.P[`${lo}_knee`].y, Math.hypot(x.P[`${lo}_knee`].x - x.P[`${lo}_hip`].x, x.P[`${lo}_knee`].z - x.P[`${lo}_hip`].z)) * 57.3;
      const shin = Math.atan2(Math.hypot(x.P[`${lo}_ankle`].x - x.P[`${lo}_knee`].x, x.P[`${lo}_ankle`].z - x.P[`${lo}_knee`].z), x.P[`${lo}_knee`].y - x.P[`${lo}_ankle`].y) * 57.3;
      expect(Math.abs(thigh)).toBeLessThan(12);
      expect(shin).toBeLessThan(12);
    }
    // the trunk upright to slightly back on the seat (not balanced over the feet): the hold's median
    const tr = hold.map((x) => Math.atan2(x.P.neck.z - x.P.hips.z, x.P.neck.y - x.P.hips.y) * 57.3).sort((a, b) => a - b)[Math.floor(hold.length / 2)];
    expect(tr).toBeLessThan(8);
    expect(tr).toBeGreaterThan(-12);
    // crossed: the right knee over the left, its foot off the floor, the left foot flat
    const crossed = hold.filter((x) => x.P.r_knee.y - x.P.l_knee.y > 0.07 && Math.min(x.heel.r.y, x.toe.r.y) > 0.05 && Math.max(x.heel.l.y, x.toe.l.y) < 0.01);
    expect(crossed.length * 20).toBeGreaterThan(1000);
    // the descent leans the trunk forward 30-50 deg
    const lean = Math.max(...out.filter((x) => x.P.hips.y > 0.62 && x.P.hips.y < 0.85).map((x) => Math.atan2(x.P.neck.z - x.P.hips.z, x.P.neck.y - x.P.hips.y) * 57.3));
    expect(lean).toBeGreaterThan(30);
    expect(lean).toBeLessThan(50);
    // no floor penetration; every sample inside the joint limits
    for (const x of out) {
      for (const s of ['l', 'r'] as const) expect(Math.min(x.heel[s].y, x.toe[s].y)).toBeGreaterThan(-0.005);
      for (const j of JOINTS) expect(withinLimits(j, x.s.joints[j], 1e-3), `${j} @${x.t}`).toBe(true);
    }
  });
  it('"sit down then stand up": sits, holds, stands up with the feet planted and ends standing', () => {
    const { out } = trace(dec('sit down then stand up', [{ action: 'sits down on the floor', legs: 'sit' }, { action: 'stands back up', legs: 'stand' }]));
    expect(out.filter(seated).length * 20).toBeGreaterThan(1200);
    const last = out[out.length - 1];
    expect(last.P.hips.y).toBeGreaterThan(0.9);
    // the left heel drifts only by the deliberate draw-back before the rise (<= 12 cm), never sideways
    expect(Math.abs(last.heel.l.x - out[0].heel.l.x)).toBeLessThan(0.02);
    expect(out[0].heel.l.z - last.heel.l.z).toBeLessThan(0.12);
  });
  it('a floor sit keeps the library pose path (no seat)', () => {
    const clip = compileClip(dec('sit on the floor', [{ action: 'sits down on the floor', legs: 'sit' }]));
    expect(clip.seats).toBeUndefined();
  });
});
