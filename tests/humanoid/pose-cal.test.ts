// Pose calibration pass (docs/gen-bench.md "Pose calibration"): the trunk and head poses re-split between their joints
// as real takes carry them (HUMANOID_POSE_CAL), and the hips' hold life (HUMANOID_HOLD_BOB).
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { compileClipDetailed } from '../../src/humanoid/compile.js';
import { sampleClip, type LaggedClip } from '../../src/humanoid/sample.js';
import { bobAt, holdBob, HOLD_BOB } from '../../src/humanoid/lively/spec.js';
import { calHead, calTrunk, poseCalMode } from '../../src/humanoid/posecal.js';
import { getPose } from '../../src/humanoid/poses.js';
import type { SequenceDecision } from '../../src/humanoid/types.js';

const SCRIPT = JSON.parse(readFileSync('data/quality/decisions-script.json', 'utf8')).entries as Record<string, { decision: SequenceDecision }>;
const lively = (stance: string) => ({ seed: 9101, stance, intensity: 'subtle', headTilt: 'slight' });
/** The wave decision under a lively character, every beat in `spine` (and `head`). */
function posed(spine = 'bow', head?: string): SequenceDecision {
  const d = structuredClone(SCRIPT['bandai_wave-right-hand_normal'].decision) as SequenceDecision;
  for (const b of d.beats) { b.poses = { ...b.poses, spine, ...(head ? { head } : {}) }; b.active = { ...(b.active ?? {}), spine: true, ...(head ? { head: true } : {}) }; }
  return { ...d, lively: lively('hip_out_right') } as unknown as SequenceDecision;
}
const compile = (d: SequenceDecision) => compileClipDetailed(d).clip as LaggedClip;
const ENV = ['HUMANOID_POSE_CAL', 'HUMANOID_HOLD_BOB'];

describe('pose calibration', () => {
  afterEach(() => { for (const k of ENV) delete process.env[k]; });

  it('keeps the trunk sum and puts about half of a bow or a lean in the pelvis, little of a slump', () => {
    for (const name of ['bow', 'lean_forward', 'hunch', 'slump', 'lean_back', 'proud_chest']) {
      const j = getPose('spine', name)!.joints;
      const [p, s, c] = calTrunk(j.spine![0], j.chest![0]);
      expect(p + s + c).toBeCloseTo(j.spine![0] + j.chest![0], 9);
    }
    const bow = calTrunk(42, 12);
    expect(bow[0] / 54).toBeGreaterThan(0.45);
    expect(bow[0] / 54).toBeLessThan(0.6);
    expect(Math.abs(calTrunk(5, 20)[0])).toBeLessThan(1);
    expect(calTrunk(0, 0)).toEqual([0, 0, 0]);
  });

  it('keeps the head sum, moves a look down and a tilt toward the neck, and keeps jut_forward', () => {
    const [n, h] = calHead(0, 14, 22);
    expect(n + h).toBeCloseTo(36, 9);
    expect(n / 36).toBeGreaterThan(0.54);
    const [tn] = calHead(2, 10, 18);
    expect(tn / 28).toBeGreaterThan(0.55);
    const [jn, jh] = calHead(0, 26, -22);
    expect(Math.abs(jn - 26)).toBeLessThan(1);
    expect(Math.abs(jh + 22)).toBeLessThan(1);
  });

  it('reads the switch: 1, trunk, head; off otherwise', () => {
    expect(poseCalMode()).toBeUndefined();
    process.env.HUMANOID_POSE_CAL = '0';
    expect(poseCalMode()).toBeUndefined();
    process.env.HUMANOID_POSE_CAL = '1';
    expect(poseCalMode()).toBe(1);
    process.env.HUMANOID_POSE_CAL = 'trunk';
    expect(poseCalMode()).toBe('trunk');
  });

  it('a standing bow hinges at the hips under the switch, with the same chest orientation and the idle seed', () => {
    const off = compile(posed('bow'));
    process.env.HUMANOID_POSE_CAL = '1';
    const on = compile(posed('bow'));
    expect(off.lively?.stance.poseCal).toBeUndefined();
    expect(on.lively?.stance.poseCal).toBe(1);
    expect(on.idle?.seed).toBe(off.idle?.seed);
    let hipsOn = 0, hipsOff = 0, sumDiff = 0;
    for (let t = 0; t <= on.durationMs; t += 50) {
      const a = sampleClip(on, t, { anatomy: false }).joints, b = sampleClip(off, t, { anatomy: false }).joints;
      hipsOn = Math.max(hipsOn, a.hips[0]); hipsOff = Math.max(hipsOff, b.hips[0]);
      sumDiff = Math.max(sumDiff, Math.abs(a.hips[0] + a.spine[0] + a.chest[0] - (b.hips[0] + b.spine[0] + b.chest[0])));
    }
    expect(hipsOn).toBeGreaterThan(hipsOff + 15);
    // (the trunk's sum moves only by what the stance and idle layers read off the new pelvis)
    expect(sumDiff).toBeLessThan(6);
  });
});

describe('hold life', () => {
  afterEach(() => { for (const k of ENV) delete process.env[k]; });

  it('the sink stays within 0 .. HOLD_BOB.m and is seeded', () => {
    const b = holdBob(9101);
    let lo = Infinity, hi = -Infinity;
    for (let t = 0; t < 60000; t += 37) { const v = bobAt(b, t); lo = Math.min(lo, v); hi = Math.max(hi, v); }
    expect(lo).toBeGreaterThanOrEqual(-1e-9);
    expect(hi).toBeLessThanOrEqual(HOLD_BOB.m + 1e-9);
    expect(hi - lo).toBeGreaterThan(HOLD_BOB.m * 0.6);
    expect(holdBob(9101)).toEqual(b);
    expect(holdBob(9102)).not.toEqual(b);
  });

  it('is stamped only under HUMANOID_HOLD_BOB=1 and lowers the standing hips a few mm', () => {
    const off = compile(posed('upright'));
    process.env.HUMANOID_HOLD_BOB = '1';
    const on = compile(posed('upright'));
    expect(off.lively?.stance.bob).toBeUndefined();
    expect(on.lively?.stance.bob).toBeDefined();
    expect(on.idle?.seed).toBe(off.idle?.seed);
    let maxDrop = 0, maxRise = 0;
    for (let t = 0; t <= on.durationMs; t += 50) {
      const d = sampleClip(on, t).root.y - sampleClip(off, t).root.y;
      maxDrop = Math.max(maxDrop, -d); maxRise = Math.max(maxRise, d);
    }
    expect(maxDrop).toBeGreaterThan(0.002);
    expect(maxDrop).toBeLessThan(HOLD_BOB.m + 0.004);
    expect(maxRise).toBeLessThan(0.002);
  });
});
