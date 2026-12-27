// Gap analysis pass (docs/gen-bench.md "Gap analysis"): the trunk moves from the hips, feet off the line and the tail
// trim (all opt-in). Each is a compile-time switch stamped on the clip; the idle seed ignores all three.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { compileClipDetailed } from '../../src/humanoid/compile.js';
import { sampleClip, type LaggedClip } from '../../src/humanoid/sample.js';
import { fk } from '../../src/humanoid/skeleton.js';
import { HIP_LEAD, STAGGER_M } from '../../src/humanoid/lively/spec.js';
import type { SequenceDecision } from '../../src/humanoid/types.js';

const SCRIPT = JSON.parse(readFileSync('data/quality/decisions-script.json', 'utf8')).entries as Record<string, { decision: SequenceDecision }>;
const lively = (stance: string) => ({ seed: 9101, stance, intensity: 'subtle', headTilt: 'slight' });
/** The wave decision with every beat leaning forward (or twisted), under a lively character. */
function leaning(spine = 'lean_forward', stance = 'hip_out_right'): SequenceDecision {
  const d = structuredClone(SCRIPT['bandai_wave-right-hand_normal'].decision) as SequenceDecision;
  for (const b of d.beats) { b.poses = { ...b.poses, spine }; b.active = { ...(b.active ?? {}), spine: true }; }
  return { ...d, lively: lively(stance) } as unknown as SequenceDecision;
}
const compile = (d: SequenceDecision) => compileClipDetailed(d).clip as LaggedClip;
const ENV = ['HUMANOID_HIP_LEAD', 'HUMANOID_STANCE_STAGGER', 'HUMANOID_TAIL_TRIM'];

describe('move from the hips', () => {
  afterEach(() => { for (const k of ENV) delete process.env[k]; });

  it('is off by default and stamped on a generic lively clip with HUMANOID_HIP_LEAD=1; the idle seed is the same', () => {
    const off = compile(leaning());
    process.env.HUMANOID_HIP_LEAD = '1';
    const on = compile(leaning());
    expect(on.lively?.stance.hipLead).toBe(1);
    expect(off.lively?.stance.hipLead).toBeUndefined();
    expect(on.idle?.seed).toBe(off.idle?.seed);
  });

  it('a forward lean tips the pelvis, keeps the trunk sum and leaves the planted feet where they were', () => {
    const off = compile(leaning());
    process.env.HUMANOID_HIP_LEAD = '1';
    const on = compile(leaning());
    let tilt = 0, sumDiff = 0, drift = 0;
    for (let t = 0; t <= on.durationMs; t += 50) {
      const a = sampleClip(on, t), b = sampleClip(off, t);
      tilt = Math.max(tilt, a.joints.hips[0] - b.joints.hips[0]);
      const sum = (s: typeof a) => s.joints.hips[0] + s.joints.spine[0] + s.joints.chest[0];
      sumDiff = Math.max(sumDiff, Math.abs(sum(a) - sum(b)));
      const wa = fk(a.joints, a.root), wb = fk(b.joints, b.root);
      for (const j of ['l_ankle', 'r_ankle'] as const) drift = Math.max(drift, Math.hypot(wa[j][0] - wb[j][0], wa[j][2] - wb[j][2]));
    }
    // lean_forward is spine 14 + chest 10: the pelvis takes HIP_LEAD.pitch of it
    expect(tilt).toBeGreaterThan(0.6 * HIP_LEAD.pitch * 24);
    expect(tilt).toBeLessThanOrEqual(HIP_LEAD.maxDeg + 0.5);
    expect(sumDiff).toBeLessThan(1.5);
    expect(drift).toBeLessThan(0.01);
  });
});

describe('feet off the line', () => {
  afterEach(() => { for (const k of ENV) delete process.env[k]; });

  it('is off by default; with HUMANOID_STANCE_STAGGER=1 a square stance stands one foot ahead (within STAGGER_M), a hip-out stance is left alone', () => {
    expect(compile(leaning('upright', 'square')).lively!.stance.stagger).toBeUndefined();
    process.env.HUMANOID_STANCE_STAGGER = '1';
    const sq = compile(leaning('upright', 'square')).lively!.stance.stagger!;
    expect(sq).toBeDefined();
    const ahead = Math.max(sq.l, sq.r), back = Math.min(sq.l, sq.r);
    expect(ahead).toBeGreaterThanOrEqual(0.8 * STAGGER_M[0] - 1e-9);
    expect(ahead).toBeLessThanOrEqual(1.2 * STAGGER_M[0] + 1e-9);
    expect(back).toBeLessThan(0);
    expect(compile(leaning('upright', 'hip_out_right')).lively!.stance.stagger).toBeUndefined();
    const on = compile(leaning('upright', 'square'));
    delete process.env.HUMANOID_STANCE_STAGGER;
    expect(on.idle?.seed).toBe(compile(leaning('upright', 'square')).idle?.seed);
  });
});

describe('tail trim (opt-in)', () => {
  afterEach(() => { for (const k of ENV) delete process.env[k]; });

  it('is off by default; HUMANOID_TAIL_TRIM=1 never lengthens a clip and keeps its idle seed', () => {
    const d = leaning();
    const def = compile(d);
    process.env.HUMANOID_TAIL_TRIM = '0';
    expect(compile(d).durationMs).toBe(def.durationMs);
    process.env.HUMANOID_TAIL_TRIM = '1';
    const trim = compile(d);
    expect(trim.durationMs).toBeLessThanOrEqual(def.durationMs);
    expect(trim.idle?.seed).toBe(def.idle?.seed);
  });
});
