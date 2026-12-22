// Liveliness pass: stance/weight, gaze, arms/wave, emotion cap, per-run seed. Off when the decision has no `lively`
// profile; deterministic per seed; feet stay planted; Tier 1 hard checks stay clean; the decision questions map.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compileClip, compileClipDetailed, sampleClip, sampleTrace } from '../../src/humanoid/index.js';
import { fk } from '../../src/humanoid/skeleton.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/index.js';
import {
  livelyQuestions, mapLively, mapLivelyBeat, pickFrom, reseedLively, rulesLively, scriptWaves,
} from '../../src/humanoid/direct/lively-decide.js';
import { HumanoidDecisionsProvider } from '../../src/humanoid/direct/index.js';
import { wavePoses, waveCycles, WAVE_HEIGHT_M } from '../../src/humanoid/lively/wave.js';
import { livelyRng } from '../../src/humanoid/lively/spec.js';
import type { DecisionAnswer } from '../../src/decide/client.js';
import type { SequenceDecision } from '../../src/humanoid/types.js';
import { decisionsResponse, FAKE_POSES } from './direct-fixtures.js';

const E: Record<string, { decision: SequenceDecision }> = JSON.parse(readFileSync('data/quality/decisions-rootmotion.json', 'utf8')).entries;
function lively(d: SequenceDecision, seed: number): SequenceDecision {
  const r = rulesLively(d.plan.script!, seed);
  return { ...d, lively: r.profile, beats: d.beats.map((b) => ({ ...b, gaze: r.beats[b.beatIndex]?.gaze, weight: r.beats[b.beatIndex]?.weight })) };
}
const trace = (d: SequenceDecision) => { const c = compileClip(d); return { c, t: sampleTrace(c, recommendedSampleCount(c)) }; };

describe('liveliness layer (System 0)', () => {
  it('is off when the decision has no lively profile, or with noLively', () => {
    const d = E.cmu_113_16_shrug.decision;
    const plain = compileClip(d);
    expect(plain.lively).toBeUndefined();
    expect(sampleClip(plain, 1000).eyes).toBeUndefined();
    const lv = lively(d, 7);
    expect(compileClipDetailed(lv, { noLively: true }).clip).toEqual(plain);
    // beat gaze / weight alone (no clip profile) change nothing
    expect(compileClip({ ...d, beats: lv.beats }).id).toBe(plain.id);
  });

  it('is deterministic per seed, and different seeds differ', () => {
    const d = E.bandai_bye_happy.decision;
    const a = compileClip(lively(d, 11)), b = compileClip(lively(d, 11)), c = compileClip(lively(d, 12));
    expect(a).toEqual(b);
    expect(a.id).not.toBe(c.id);
    expect(sampleClip(a, 1500)).toEqual(sampleClip(b, 1500));
  });

  it('keeps Tier 1 hard checks clean and adds no foot sliding on the eval set', { timeout: 20_000 }, () => {
    for (const [id, e] of Object.entries(E)) {
      const before = trace(e.decision), after = trace(lively(e.decision, 99));
      const r0 = runHumanoidChecks(before.c, before.t, e.decision), r1 = runHumanoidChecks(after.c, after.t, lively(e.decision, 99));
      for (const h of HUMANOID_HARD_CHECKS) expect(r1.find((r) => r.name === h)?.pass, `${id} ${h}`).toBe(true);
      const slid0 = r0.find((r) => r.name === 'foot_sliding')?.pass, slid1 = r1.find((r) => r.name === 'foot_sliding')?.pass;
      if (slid0) expect(slid1, `${id} foot_sliding`).toBe(true);
    }
  });

  it('hip-out stance: weight foot planted, pelvis drops on the free side, free knee bends', () => {
    const d = lively(E.cmu_113_21_standing.decision, 3);
    d.lively = { ...d.lively!, stance: 'hip_out_left' };
    const c = compileClip(d);
    const s = sampleClip(c, 1500);
    // left hip up on average (the idle layer's weight shift rolls the pelvis around it)
    const ts = Array.from({ length: 21 }, (_, i) => (c.durationMs * i) / 20);
    expect(ts.reduce((a, t) => a + sampleClip(c, t).joints.hips[2], 0) / ts.length).toBeGreaterThan(0.5);
    expect(s.joints.r_knee[0]).toBeGreaterThan(s.joints.l_knee[0] + 1);
    const p = fk(s.joints, s.root);
    expect(Math.abs(p.l_ankle[1] - p.r_ankle[1])).toBeLessThan(0.02); // both inside Tier 1's 2 cm planted band
  });

  it('the head leads the move: gaze turns before the arm arrives', () => {
    const d = lively(E['bandai_raise-up-right-hand_normal'].decision, 5);
    d.beats = d.beats.map((b) => ({ ...b, gaze: 'active_hand' }));
    const c = compileClip(d);
    const seg = c.lively!.gaze.segs.find((s) => !s.viewer && s.t > 0)!;
    const t0 = Math.max(...c.keys.filter((k) => k.beatIndex === -1).map((k) => k.tMs)); // the move starts here
    expect(t0 - seg.t).toBeGreaterThanOrEqual(100);
    expect(t0 - seg.t).toBeLessThanOrEqual(200);
  });

  it('stands still: no glances, no re-plants', () => {
    const c = compileClip(lively(E.cmu_113_21_standing.decision, 1));
    expect(c.lively!.gaze.segs.filter((s) => !s.viewer)).toHaveLength(0);
    expect(c.lively!.stance.steps).toHaveLength(0);
  });

  it('wave: height and elbow parameters, per-cycle variation', () => {
    const hi = wavePoses('r', 'overhead', 'open', 'shoulder', 0), lo = wavePoses('r', 'chest', 'sharp', 'wrist', 0);
    const wy = (j: typeof hi.centre) => fk(j, { x: 0, y: 0, z: 0, yaw: 0 }).r_wrist[1] - fk(j, { x: 0, y: 0, z: 0, yaw: 0 }).r_shoulder[1];
    expect(wy(hi.centre)).toBeCloseTo(WAVE_HEIGHT_M.overhead, 1);
    expect(wy(lo.centre)).toBeCloseTo(WAVE_HEIGHT_M.chest, 1);
    expect(-lo.centre.r_elbow![0]).toBeGreaterThan(-hi.centre.r_elbow![0] + 60);
    const cyc = waveCycles(4, 600, livelyRng(1, 8));
    expect(new Set(cyc.periods).size).toBeGreaterThan(1);
    expect(cyc.amps[3]).toBeLessThan(cyc.amps[0]);
  });
});

describe('liveliness questions (System 1)', () => {
  const script = E.bandai_bye_happy.decision.plan.script!;
  it('asks clip, wave (only for waves) and per-beat gaze / weight questions', () => {
    const qs = livelyQuestions(script, E.bandai_bye_happy.decision.plan.beats, 'Waves goodbye happily');
    expect(scriptWaves(script)).toBe(true);
    expect(qs.map((q) => q.name)).toEqual(expect.arrayContaining(['l__stance', 'l__head_tilt', 'l__intensity', 'l__wave_height', 'l__wave_style', 'l__wave_elbow', 'b0__gaze', 'b0__weight']));
    const bow = E.bandai_bow_normal.decision;
    expect(livelyQuestions(bow.plan.script!, bow.plan.beats, 'Bows').some((q) => q.name.startsWith('l__wave'))).toBe(false);
  });

  it('samples only the style picks with the seed; semantic picks take the most probable option', () => {
    const ans = (name: string, probs: [string, number][]): DecisionAnswer => ({ type: 'choice', name, choice: probs[0][0], confidence: probs[0][1], probabilities: probs.map(([value, probability]) => ({ value, probability })) } as DecisionAnswer);
    const byName = {
      l__stance: ans('l__stance', [['hip_out_left', 0.4], ['hip_out_right', 0.35], ['square', 0.25]]),
      l__head_tilt: ans('l__head_tilt', [['slight', 0.6], ['marked', 0.4]]),
      l__intensity: ans('l__intensity', [['subtle', 0.55], ['clear', 0.45]]),
      l__wave_height: ans('l__wave_height', [['head', 0.5], ['shoulder', 0.5]]),
    };
    const stances = new Set<string>();
    for (let s = 0; s < 40; s++) {
      const m = mapLively(byName, script, s);
      stances.add(m.profile.stance);
      expect(m.profile.intensity).toBe('subtle');
      expect(m.profile).toEqual(mapLively(byName, script, s).profile);
    }
    expect(stances.size).toBeGreaterThan(1);
    const m = mapLively(byName, script, 3);
    expect(m.profile.sampled).toEqual(['l__stance', 'l__head_tilt', 'l__wave_height']);
    expect(m.refusals).toEqual(['l__wave_style', 'l__wave_elbow']); // rules fallback
    expect(reseedLively(m.profile, 3)).toEqual(m.profile);
    expect(pickFrom([{ value: 'a', probability: 0.9 }, { value: 'b', probability: 0.1 }], ['a', 'b'])).toBe('a');
  });

  it('beat gaze / weight map from answers, falling back to the script text', () => {
    const d = { ...E.bandai_bye_happy.decision.beats[0], probabilities: {} };
    const refusals = mapLivelyBeat(d, script.beats[0], { b0__gaze: { type: 'choice', name: 'b0__gaze', choice: 'active_hand', confidence: 0.8, probabilities: [{ value: 'active_hand', probability: 0.8 }] } as DecisionAnswer });
    expect(d.gaze).toBe('active_hand');
    expect(refusals).toEqual(['b0__weight']);
    expect(d.weight).toBeDefined();
  });

  it('the Decisions provider asks them in the same request and stamps the seed; lively:false does not', async () => {
    const plan = { ...E.bandai_bye_happy.decision.plan, seed: 1234 };
    let questions: { name: string }[] = [];
    const fn = (async (_u: unknown, init: { body: string }) => {
      questions = JSON.parse(init.body).questions;
      return new Response(JSON.stringify(decisionsResponse(questions as never, (_n, v) => ({ choice: v[0], confidence: 0.9 }))), { status: 200 });
    }) as unknown as typeof fetch;
    const d = await new HumanoidDecisionsProvider({ call: { apiKey: 'k', fetch: fn }, cacheSize: 0 }).decide(plan, FAKE_POSES);
    expect(questions.some((q) => q.name === 'l__stance')).toBe(true);
    expect(d.lively?.seed).toBe(1234);
    expect(d.beats[0].gaze).toBe('viewer');
    await new HumanoidDecisionsProvider({ call: { apiKey: 'k', fetch: fn }, cacheSize: 0, lively: false }).decide(plan, FAKE_POSES);
    expect(questions.some((q) => q.name.startsWith('l__') || q.name.endsWith('__gaze'))).toBe(false);
  });
});
