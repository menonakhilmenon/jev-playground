// Body weight pass (docs/gen-bench.md "Weight"): the hips counter the upper body fore / aft (HUMANOID_COUNTER), the
// knees give with a move (HUMANOID_KNEE_GIVE), the pelvis turns under a twisted trunk (HUMANOID_HIP_TURN), the free
// knee bends under a weight shift (HUMANOID_FREE_KNEE), the idle sway is smaller (HUMANOID_IDLE_CALM); and the weight
// metrics (judge/weight.ts).
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { compileClipDetailed } from '../../src/humanoid/compile.js';
import { sampleClip, type LaggedClip } from '../../src/humanoid/sample.js';
import { fkFull } from '../../src/humanoid/skeleton.js';
import { bodySpecOf } from '../../src/humanoid/lively/body.js';
import { REAL_WEIGHT, WEIGHT_KEYS, summarizeWeight, weightOfClip } from '../../src/humanoid/judge/weight.js';
import type { SequenceDecision } from '../../src/humanoid/types.js';

const SCRIPT = JSON.parse(readFileSync('data/quality/decisions-script.json', 'utf8')).entries as Record<string, { decision: SequenceDecision }>;
const lively = (stance: string) => ({ seed: 9101, stance, intensity: 'subtle', headTilt: 'slight' });
/** The wave decision under a lively character with each beat's poses replaced. */
function posed(poses: Record<string, string>): SequenceDecision {
  const d = structuredClone(SCRIPT['bandai_wave-right-hand_normal'].decision) as SequenceDecision;
  for (const b of d.beats) { b.poses = { ...b.poses, ...poses }; b.active = { ...(b.active ?? {}), ...Object.fromEntries(Object.keys(poses).map((k) => [k, true])) }; }
  return { ...d, lively: lively('square') } as unknown as SequenceDecision;
}
const compile = (d: SequenceDecision) => compileClipDetailed(d).clip as LaggedClip;
const ENV = ['HUMANOID_COUNTER', 'HUMANOID_KNEE_GIVE', 'HUMANOID_HIP_TURN', 'HUMANOID_FREE_KNEE', 'HUMANOID_IDLE_CALM'];
const BODY_ENV = ENV.slice(0, 4);
/** Every body switch off, then `on` (one of them) on. */
const only = (on?: string) => { for (const k of BODY_ENV) process.env[k] = k === on ? '1' : '0'; };
const heading = (q: { x: number; y: number; z: number; w: number }) => {
  // forward (0, 0, 1) rotated by q, on the floor
  const x = 2 * (q.x * q.z + q.w * q.y), z = 1 - 2 * (q.x * q.x + q.y * q.y);
  return (Math.atan2(x, z) * 180) / Math.PI;
};
function frames(c: LaggedClip) {
  const out: ReturnType<typeof fkFull>[] = [];
  for (let t = 0; t <= c.durationMs; t += 50) { const s = sampleClip(c, t); out.push(fkFull(s.joints, s.root)); }
  return out;
}

describe('body weight', () => {
  afterEach(() => { for (const k of ENV) delete process.env[k]; });

  it('reads its switches (on unless 0); all off the clip has no body spec, and the idle seed does not depend on them', () => {
    expect(bodySpecOf(1000)).toEqual({ dur: 1000, counter: 1, give: 1, turn: 1, freeKnee: 1 });
    only('HUMANOID_COUNTER');
    expect(bodySpecOf(1000)).toEqual({ dur: 1000, counter: 1 });
    only();
    expect(bodySpecOf(1000)).toBeUndefined();
    const d = posed({ spine: 'bow' });
    const off = compile(d);
    expect(off.lively?.stance.body).toBeUndefined();
    for (const k of ENV) process.env[k] = '1';
    const on = compile(d);
    expect(on.lively?.stance.body).toBeDefined();
    expect(on.idle?.seed).toBe(off.idle?.seed);
  });

  it('counter: the hips go back under a bow, the feet stay where they were', () => {
    const d = posed({ spine: 'bow', right_arm: 'rest' });
    only();
    const off = frames(compile(d));
    only('HUMANOID_COUNTER');
    const on = frames(compile(d));
    let back = 0, feet = 0;
    for (let i = 0; i < on.length; i++) {
      const mid = (f: (typeof on)[number]) => (f.pos.l_ankle.z + f.pos.r_ankle.z) / 2;
      back = Math.max(back, (off[i].pos.hips.z - mid(off[i])) - (on[i].pos.hips.z - mid(on[i])));
      feet = Math.max(feet, on[i].pos.l_ankle.distanceTo(off[i].pos.l_ankle), on[i].pos.r_ankle.distanceTo(off[i].pos.r_ankle));
    }
    expect(back).toBeGreaterThan(0.025);
    expect(feet).toBeLessThan(0.005);
  });

  it('give: the pelvis sinks during a move and comes back up in the hold', () => {
    const d = posed({ right_arm: 'point_side', left_arm: 'reach_forward' });
    only();
    const c0 = compile(d);
    const off = frames(c0);
    only('HUMANOID_KNEE_GIVE');
    const c1 = compile(d);
    const on = frames(c1);
    const dy = on.map((f, i) => f.pos.hips.y - off[i].pos.hips.y);
    expect(Math.min(...dy)).toBeLessThan(-0.01);
    expect(Math.min(...dy)).toBeGreaterThan(-0.06);
    expect(Math.abs(dy[dy.length - 1])).toBeLessThan(0.004);
    for (let i = 0; i < on.length; i++) for (const s of ['l', 'r'] as const) expect(on[i].pos[`${s}_ankle`].distanceTo(off[i].pos[`${s}_ankle`])).toBeLessThan(0.005);
  });

  it('turn: the pelvis turns under a twisted trunk and the chest keeps its heading', () => {
    const d = posed({ spine: 'twist_left' });
    only();
    const off = frames(compile(d));
    only('HUMANOID_HIP_TURN');
    const on = frames(compile(d));
    let pelvis = 0, chest = 0;
    for (let i = 0; i < on.length; i++) {
      pelvis = Math.max(pelvis, heading(on[i].rot.hips) - heading(off[i].rot.hips));
      chest = Math.max(chest, Math.abs(heading(on[i].rot.chest) - heading(off[i].rot.chest)));
    }
    expect(pelvis).toBeGreaterThan(12);
    expect(chest).toBeLessThan(5);
  });

  it('free knee: a weight shift bends the unloaded knee further', () => {
    const d = { ...posed({}), lively: lively('hip_out_left') } as unknown as SequenceDecision;
    const lr = (c: LaggedClip) => { let m = 0; for (let t = 0; t <= c.durationMs; t += 50) { const j = sampleClip(c, t).joints; m = Math.max(m, Math.abs(j.l_knee[0] - j.r_knee[0])); } return m; };
    only();
    const off = lr(compile(d));
    only('HUMANOID_FREE_KNEE');
    expect(lr(compile(d))).toBeGreaterThan(off + 3);
  });

  it('idle calm: the idle weight sway is smaller, nothing else in the spec changes', () => {
    const d = posed({});
    const off = compile(d);
    process.env.HUMANOID_IDLE_CALM = '1';
    const on = compile(d);
    expect(on.idle?.shift ?? 1).toBeLessThan(off.idle?.shift ?? 1);
    expect(on.idle?.seed).toBe(off.idle?.seed);
    expect(on.lively).toEqual(off.lively);
  });

  it('weight metrics: finite on a standing clip, the real reference covers every metric', () => {
    const w = weightOfClip(compile(posed({ right_arm: 'point_side' })));
    expect(w.standS).toBeGreaterThan(1);
    for (const k of WEIGHT_KEYS) if (k !== 'settle' && k !== 'lead') expect(Number.isFinite(w[k])).toBe(true);
    expect(summarizeWeight([w]).hipsCorr.n).toBe(1);
    for (const k of WEIGHT_KEYS) expect(Number.isFinite(REAL_WEIGHT[k])).toBe(true);
  });
});
