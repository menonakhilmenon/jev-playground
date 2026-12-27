// Flow pass (docs/gen-bench.md "Flow"): the flow metrics, the beat overlap (on by default), the plateau tangents and the
// moving holds (both opt-in).
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { BEAT_OVERLAP, compileClipDetailed, composePose, driftPose, mainMoverBlend, MOVING_HOLD } from '../../src/humanoid/compile.js';
import { clipFlow, flowOfPositions, summarizeFlow } from '../../src/humanoid/judge/flow.js';
import { sampleClip, type LaggedClip } from '../../src/humanoid/sample.js';

import { fk } from '../../src/humanoid/skeleton.js';
import { JOINTS, type HumanoidClip, type SequenceDecision } from '../../src/humanoid/types.js';
import type { JointPose } from '../../src/humanoid/skeleton.js';

const SCRIPT = JSON.parse(readFileSync('data/quality/decisions-script.json', 'utf8')).entries as Record<string, { decision: SequenceDecision }>;
const lively = { seed: 9101, stance: 'hip_out_right', intensity: 'subtle', headTilt: 'slight' };
/** A two-beat script decision (stretch, then yawn) under a lively character, flat-footed (the overlap leaves a tiptoe
 *  alone): a generic clip with a pose -> hold -> move join. */
function stretch(): SequenceDecision {
  const d = { ...structuredClone(SCRIPT['cmu_113_23_stretch_yawn'].decision), lively } as unknown as SequenceDecision;
  for (const b of d.beats) b.poses = { ...b.poses, legs: 'stand' };
  return d;
}
const compile = (d: SequenceDecision, o: Parameters<typeof compileClipDetailed>[1] = {}) => compileClipDetailed(d, o).clip as LaggedClip;
const ENV = ['HUMANOID_BEAT_OVERLAP', 'HUMANOID_PLATEAU', 'HUMANOID_MOVING_HOLD'];
const same = (a: JointPose, b: JointPose, tol = 0) => JOINTS.every((j) => a[j].every((v: number, i: number) => Math.abs(v - b[j][i]) <= tol));
/** Body-mean speed (m/s) of the keys at t (no layers), from a 10 ms central difference. */
function speedAt(clip: HumanoidClip, t: number): number {
  const bare = { id: '', prompt: '', durationMs: clip.durationMs, keys: clip.keys, ...((clip as LaggedClip).tangents ? { tangents: (clip as LaggedClip).tangents } : {}) } as LaggedClip;
  const a = sampleClip(bare, t - 5, { anatomy: false }), b = sampleClip(bare, t + 5, { anatomy: false });
  const pa = fk(a.joints, a.root), pb = fk(b.joints, b.root);
  return JOINTS.reduce((s, j) => s + Math.hypot(pb[j][0] - pa[j][0], pb[j][1] - pa[j][1], pb[j][2] - pa[j][2]), 0) / JOINTS.length / 0.01;
}

describe('flow metrics', () => {
  it('reads a dead stop between two moves as a full stop and a V as a dip', () => {
    // one joint (the hips) moves along x: two bell-shaped moves, with a 400 ms hold between (stop) or overlapping (V)
    const pos = (overlap: boolean) => Array.from({ length: 181 }, (_, i) => {
      const t = i / 60;
      const bell = (t0: number, d: number) => { const u = Math.min(1, Math.max(0, (t - t0) / d)); return u * u * u * (10 - 15 * u + 6 * u * u); };
      const x = 0.5 * bell(0.2, 0.8) + 0.5 * bell(overlap ? 0.8 : 1.4, 0.8);
      return Object.fromEntries(JOINTS.map((j) => [j, [x, 1, 0] as [number, number, number]]));
    });
    const stop = flowOfPositions(pos(false), 1, [Math.round(1.4 * 60)]), v = flowOfPositions(pos(true), 1, [Math.round(1.0 * 60)]);
    expect(stop.dips[0]).toBeLessThan(0.05);
    expect(v.dips[0]).toBeGreaterThan(0.3);
    expect(stop.troughs[0]).toBeGreaterThan(v.troughs[0]);
    const s = summarizeFlow([stop, v]);
    expect(s.stopShare).toBe(0.5);
    expect(s.boundaries).toBe(2);
  });
});

describe('beat overlap', () => {
  afterEach(() => { for (const k of ENV) delete process.env[k]; });

  it('starts the next move inside the hold, composed (on by default); HUMANOID_BEAT_OVERLAP=0 = the beats in sequence', () => {
    const off = compile(stretch(), { beatOverlap: 0 });
    const on = compile(stretch(), { beatOverlap: 1 });
    expect(compile(stretch()).keys).toEqual(on.keys);
    process.env.HUMANOID_BEAT_OVERLAP = '0';
    expect(compile(stretch()).keys).toEqual(off.keys);
    // the hold between the beats is gone: the join is a composed window of blend keys
    const role = (k: unknown) => (k as { role?: string }).role;
    expect(on.keys.some((k) => role(k) === 'blend')).toBe(true);
    expect(off.keys.some((k) => role(k) === 'blend')).toBe(false);
    // the second beat's arrival pose is unchanged; the clip is not longer
    const arrive = (c: HumanoidClip, b: number) => c.keys.filter((k) => k.beatIndex === b && k.kind === 'pose' && !(k as { role?: string }).role).pop()!;
    const b1 = Math.max(...off.keys.map((k) => k.beatIndex));
    expect(same(arrive(on, b1).joints, arrive(off, b1).joints, 0.01)).toBe(true);
    expect(on.durationMs).toBeLessThanOrEqual(off.durationMs);
    // the body keeps moving through the join (keys only, idle off): its slowest moment between the arrivals is faster
    const slowest = (c: HumanoidClip) => { const a0 = arrive(c, 0).tMs - 150, a1 = arrive(c, b1).tMs - 200; let m = Infinity; for (let t = a0; t <= a1; t += 10) m = Math.min(m, speedAt(c, t)); return m; };
    expect(slowest(on)).toBeGreaterThan(slowest(off) + 0.01);
    expect(BEAT_OVERLAP.into).toBeGreaterThan(0);
  });

  it('keeps a held pose (the words say hold) and a bent stance', () => {
    expect(compile(stretch(), { beatOverlap: 1 }).keys).not.toEqual(compile(stretch(), { beatOverlap: 0 }).keys);
    const tip = { ...structuredClone(SCRIPT['cmu_113_23_stretch_yawn'].decision), lively } as unknown as SequenceDecision;
    expect(compile(tip, { beatOverlap: 1 }).keys).toEqual(compile(tip, { beatOverlap: 0 }).keys);
    const d = stretch();
    const sb = d.plan.script!.beats[0];
    sb.action = `${sb.action}, then holds it`;
    expect(compile(d, { beatOverlap: 1 }).keys).toEqual(compile(d, { beatOverlap: 0 }).keys);
  });

  it('keeps a look beat\'s fixation (an arrival that turns only the head)', () => {
    const F = JSON.parse(readFileSync('tests/humanoid/look-fixtures.json', 'utf8')).entries as Record<string, { decision: SequenceDecision }>;
    const d = F.look_left_right.decision;
    expect(compile(d, { beatOverlap: 1 }).keys).toEqual(compile(d, { beatOverlap: 0 }).keys);
  });

  it('flow metrics see the join move', () => {
    const off = clipFlow(compile(stretch(), { beatOverlap: 0 }), 'noidle'), on = clipFlow(compile(stretch(), { beatOverlap: 1 }), 'noidle');
    const low = (x: number[]) => Math.min(...x.map((v) => (Number.isFinite(v) ? v : 0)));
    expect(on.dips.length).toBeGreaterThan(0);
    expect(low(on.dips)).toBeGreaterThan(0.15);
    expect(low(on.dips)).toBeGreaterThan(low(off.dips));
  });
});

describe('plateau tangents and moving holds', () => {
  afterEach(() => { for (const k of ENV) delete process.env[k]; });

  it('is stamped on a generic clip only when on, and plays C1 through a key the motion goes on through', () => {
    expect(compile(stretch()).tangents).toBeUndefined();
    const on = compile(stretch(), { plateau: true });
    process.env.HUMANOID_PLATEAU = '1';
    expect(compile(stretch()).tangents).toBe('plateau');
    expect(on.tangents).toBe('plateau');
    // a hand-made three-key chain: rest -> halfway -> arms up, eased; the middle key is passed through, not stopped on
    const rest = composePose({ head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand' }).joints;
    const up = composePose({ head: 'neutral', spine: 'upright', left_arm: 'raise_overhead', right_arm: 'raise_overhead', legs: 'stand' }).joints;
    const mid = Object.fromEntries(JOINTS.map((j) => [j, rest[j].map((v, i) => (v + up[j][i]) / 2)])) as JointPose;
    const root = { x: 0, y: 0.9, z: 0, yaw: 0 };
    const keys = [
      { tMs: 0, beatIndex: 0, joints: rest, root, easing: 'ease_in_out', kind: 'rest' as const },
      { tMs: 500, beatIndex: 0, joints: mid, root, easing: 'ease_in_out', kind: 'pose' as const },
      { tMs: 1000, beatIndex: 0, joints: up, root, easing: 'linear', kind: 'pose' as const },
    ];
    const eased = { id: 'e', prompt: '', durationMs: 1000, keys } as HumanoidClip;
    const pl = { ...eased, tangents: 'plateau' } as LaggedClip;
    expect(speedAt(eased, 500)).toBeLessThan(0.02);
    expect(speedAt(pl, 500)).toBeGreaterThan(0.15);
    // at the ends it still starts and stops at rest
    expect(speedAt(pl, 6)).toBeLessThan(0.05);
  });

  it('anticipation and overshoot reverse only the joints that carry the move', () => {
    const rest = composePose({ head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand' }).joints;
    const up = composePose({ head: 'look_left', spine: 'upright', left_arm: 'rest', right_arm: 'raise_overhead', legs: 'stand' }).joints;
    const ant = mainMoverBlend(rest, up, -0.15, 0.06);
    // the raised arm (the big mover) winds back; the head (a small turn) is already on its way
    const deg = (p: JointPose, j: 'r_shoulder' | 'neck') => p[j].map((v, i) => v - rest[j][i]);
    const dir = (j: 'r_shoulder' | 'neck') => up[j].map((v, i) => v - rest[j][i]);
    const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);
    expect(dot(deg(ant, 'r_shoulder'), dir('r_shoulder'))).toBeLessThan(0);
    expect(dot(deg(ant, 'neck'), dir('neck'))).toBeGreaterThanOrEqual(0);
  });

  it('a moving hold drifts on along the arrival, at most MOVING_HOLD.maxDeg, never in the legs', () => {
    const rest = composePose({ head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand' }).joints;
    const up = composePose({ head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'raise_overhead', legs: 'squat' }).joints;
    const d = driftPose(rest, up)!;
    expect(d).toBeDefined();
    for (const j of ['l_hip', 'l_knee', 'r_ankle', 'hips'] as const) expect(d[j]).toEqual(up[j]);
    const moved = Math.max(...JOINTS.flatMap((j) => d[j].map((v, i) => Math.abs(v - up[j][i]))));
    expect(moved).toBeGreaterThan(0.2);
    expect(moved).toBeLessThan(MOVING_HOLD.maxDeg * 2 + 0.5);
    const on = compile(stretch(), { movingHold: true, beatOverlap: 0 }), off = compile(stretch(), { beatOverlap: 0 });
    expect(on.keys.length).toBe(off.keys.length);
    const holdsOn = on.keys.filter((k, i) => k.kind === 'hold' && !(k as { role?: string }).role && i > 0 && !same(k.joints, on.keys[i - 1].joints));
    expect(holdsOn.length).toBeGreaterThan(0);
  });
});
