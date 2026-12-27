// Part timing pass (docs/gen-bench.md "Part timing"): the trunk's own transition times (on by default), the trunk
// size words (opt-in), the gated hip lead (opt-in) and the larger pelvis roll (opt-in).
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { compileClipDetailed, partTimeOff, trunkSizeFactor, TRUNK_SMALL } from '../../src/humanoid/compile.js';
import { partGate, sampleClip, type LaggedClip } from '../../src/humanoid/sample.js';
import { PART_SIGMA, PELVIS_ROLL_UP } from '../../src/humanoid/lively/spec.js';
import type { SequenceDecision } from '../../src/humanoid/types.js';

const SCRIPT = JSON.parse(readFileSync('data/quality/decisions-script.json', 'utf8')).entries as Record<string, { decision: SequenceDecision }>;
const lively = (stance: string) => ({ seed: 9101, stance, intensity: 'subtle', headTilt: 'slight' });
/** The wave decision under a lively character, its beats alternating `spine` and upright. */
function leaning(spine = 'lean_forward', stance = 'hip_out_right'): SequenceDecision {
  const d = structuredClone(SCRIPT['bandai_wave-right-hand_normal'].decision) as SequenceDecision;
  for (const b of d.beats) { b.poses = { ...b.poses, spine }; b.active = { ...(b.active ?? {}), spine: true }; }
  return { ...d, lively: lively(stance) } as unknown as SequenceDecision;
}
const compile = (d: SequenceDecision) => compileClipDetailed(d).clip as LaggedClip;
const ENV = ['HUMANOID_PART_TIME', 'HUMANOID_TRUNK_SIZE', 'HUMANOID_HIP_LEAD', 'HUMANOID_PELVIS_ROLL'];

describe('part timing', () => {
  afterEach(() => { for (const k of ENV) delete process.env[k]; });

  it('is stamped on a generic lively clip by default, absent with HUMANOID_PART_TIME=0; the idle seed is the same', () => {
    const on = compile(leaning());
    process.env.HUMANOID_PART_TIME = '0';
    const off = compile(leaning());
    expect(on.lively?.partTime?.sigma).toEqual(PART_SIGMA);
    expect(off.lively?.partTime).toBeUndefined();
    expect(on.idle?.seed).toBe(off.idle?.seed);
    expect(on.durationMs).toBe(off.durationMs);
  });

  it('moves only the trunk joints, keeps a long hold exactly and makes the trunk land later than the keys', () => {
    const on = compile(leaning());
    process.env.HUMANOID_PART_TIME = '0';
    const off = compile(leaning());
    let arm = 0, trunk = 0;
    for (let t = 0; t <= on.durationMs; t += 20) {
      const a = sampleClip(on, t, { anatomy: false }), b = sampleClip(off, t, { anatomy: false });
      for (const j of ['l_elbow', 'r_elbow', 'l_hip', 'r_knee'] as const) arm = Math.max(arm, ...a.joints[j].map((x, i) => Math.abs(x - b.joints[j][i])));
      trunk = Math.max(trunk, ...a.joints.chest.map((x, i) => Math.abs(x - b.joints.chest[i])));
    }
    expect(trunk).toBeGreaterThan(0.2);
    // the arms and legs differ only through the layers that read the trunk (stance IK, facing): a little
    expect(arm).toBeLessThan(trunk + 6);
    // the last key's pose is reached (the settle is longer than the kernel)
    const end = on.durationMs;
    const a = sampleClip(on, end, { anatomy: false }).joints.chest, b = sampleClip(off, end, { anatomy: false }).joints.chest;
    for (let i = 0; i < 3; i++) expect(Math.abs(a[i] - b[i])).toBeLessThan(0.2);
  });

  it('the kernel closes inside the off windows and opens over PART_FADE_MS', () => {
    const pt = { sigma: { chest: 80 }, shift: {}, off: [[1000, 2000]] as [number, number][] };
    expect(partGate(pt, 1500)).toBe(0);
    expect(partGate(pt, 2000)).toBe(0);
    expect(partGate(pt, 2075)).toBeCloseTo(0.5, 5);
    expect(partGate(pt, 2200)).toBe(1);
    expect(partGate(pt, 500)).toBe(1);
  });

  it('partTimeOff merges dance windows with cycling keys', () => {
    const k = (tMs: number, role?: string) => ({ tMs, role, beatIndex: 0, joints: compile(leaning()).keys[0].joints, root: { x: 0, y: 0.97, z: 0, yaw: 0 }, easing: 'linear', kind: 'pose' }) as never;
    const w = partTimeOff([k(0), k(500, 'cycle'), k(900), k(3000)], [[800, 1200]], []);
    expect(w).toEqual([[0, 1200]]);
  });
});

describe('trunk size words (opt-in)', () => {
  afterEach(() => { for (const k of ENV) delete process.env[k]; });

  it('a small word plays TRUNK_SMALL, a held pose keeps the size it had, a plain direction plays the pose', () => {
    expect(trunkSizeFactor('lean slightly toward the road', false, 'lean_forward')).toBe(TRUNK_SMALL);
    expect(trunkSizeFactor('hold', true, 'lean_forward', { pose: 'lean_forward', f: TRUNK_SMALL })).toBe(TRUNK_SMALL);
    expect(trunkSizeFactor('stay bent forward', false, 'lean_forward', { pose: 'lean_forward', f: TRUNK_SMALL })).toBe(TRUNK_SMALL);
    expect(trunkSizeFactor('bow deeply', false, 'bow', { pose: 'lean_forward', f: TRUNK_SMALL })).toBe(1);
  });
});

describe('pelvis roll and gated hip lead (opt-in)', () => {
  afterEach(() => { for (const k of ENV) delete process.env[k]; });

  it('HUMANOID_PELVIS_ROLL=1 stamps the larger roll, HUMANOID_HIP_LEAD=2 the gated hip lead; neither changes the idle seed', () => {
    const def = compile(leaning());
    process.env.HUMANOID_PELVIS_ROLL = '1';
    process.env.HUMANOID_HIP_LEAD = '2';
    const on = compile(leaning());
    expect(on.lively?.stance.roll).toBe(PELVIS_ROLL_UP);
    expect(on.lively?.stance.hipLead).toBe(1);
    expect(on.lively?.stance.hipLeadV?.min).toBeGreaterThan(0);
    expect(def.lively?.stance.roll).toBeUndefined();
    expect(on.idle?.seed).toBe(def.idle?.seed);
  });
});
