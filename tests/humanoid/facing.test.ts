// Body facing (lively stance, docs/gen-bench.md "Facing"): the body turns on planted feet toward a one-handed gesture;
// the spec carries the switch (HUMANOID_FACING=0 at build time = the square stance, as before).
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { compileClipDetailed } from '../../src/humanoid/compile.js';
import { sampleClip, type LaggedClip } from '../../src/humanoid/sample.js';
import { fk } from '../../src/humanoid/skeleton.js';
import { armFacing } from '../../src/humanoid/lively/layer.js';
import { FACE_MAX } from '../../src/humanoid/lively/spec.js';
import type { Euler, JointName, SequenceDecision } from '../../src/humanoid/types.js';

const SCRIPT = JSON.parse(readFileSync('data/quality/decisions-script.json', 'utf8')).entries as Record<string, { decision: SequenceDecision }>;
// the lively character the UI's decisions carry (decision.lively)
const LIVELY = { seed: 9101, stance: 'hip_out_right', intensity: 'subtle', headTilt: 'slight' };
const wave = () => ({ ...structuredClone(SCRIPT['bandai_wave-right-hand_normal'].decision), lively: LIVELY } as unknown as SequenceDecision);

function trace(clip: LaggedClip) {
  const out: { yaw: number; l: number[]; r: number[] }[] = [];
  for (let t = 0; t <= clip.durationMs; t += 40) {
    const s = sampleClip(clip, t);
    const w = fk(s.joints, s.root);
    out.push({ yaw: s.root.yaw, l: w.l_ankle, r: w.r_ankle });
  }
  return out;
}

describe('body facing', () => {
  afterEach(() => { delete process.env.HUMANOID_FACING; });

  it('is on by default and off with HUMANOID_FACING=0 (read when the spec is built)', () => {
    expect((compileClipDetailed(wave()).clip as LaggedClip).lively?.face).toBe(1);
    process.env.HUMANOID_FACING = '0';
    expect((compileClipDetailed(wave()).clip as LaggedClip).lively?.face).toBeUndefined();
  });

  it('a one-handed wave turns the body a few degrees while the planted feet stay put', () => {
    const on = trace(compileClipDetailed(wave()).clip as LaggedClip);
    process.env.HUMANOID_FACING = '0';
    const off = trace(compileClipDetailed(wave()).clip as LaggedClip);
    const turn = Math.max(...on.map((x, i) => Math.abs(x.yaw - off[i].yaw)));
    expect(turn).toBeGreaterThan(2);
    expect(turn).toBeLessThanOrEqual(FACE_MAX);
    // the leg IK keeps every ankle where the square stance put it (sub-millimetre)
    const drift = Math.max(...on.map((x, i) => Math.max(Math.hypot(x.l[0] - off[i].l[0], x.l[2] - off[i].l[2]), Math.hypot(x.r[0] - off[i].r[0], x.r[2] - off[i].r[2]))));
    expect(drift).toBeLessThan(0.005);
  });

  it('the arms ask for a turn toward the reaching side; symmetric arms cancel', () => {
    const rest: Partial<Record<JointName, Euler>> = {};
    const chain = (j: Partial<Record<JointName, Euler>>) => () => j as Record<JointName, Euler>;
    expect(Math.abs(armFacing(chain(rest), 1000))).toBeLessThan(0.5);
    // a shoulder flexed forward 90 deg (the arm points ahead): the sign of the rotation that points it forward is found
    // from the skeleton itself, so the test does not depend on the Euler convention
    const fwd = ([90, -90] as const).map((a) => [a, 0, 0] as Euler).find((e) => fk({ r_shoulder: e }, { x: 0, y: 0, z: 0, yaw: 0 }).r_wrist[2] > 0.3)!;
    expect(fwd).toBeDefined();
    const right = armFacing(chain({ r_shoulder: fwd }), 1000);
    const left = armFacing(chain({ l_shoulder: fwd }), 1000);
    expect(right).toBeGreaterThan(4); // the right shoulder comes forward: the body turns to its left (+)
    expect(left).toBeLessThan(-4);
    expect(Math.abs(armFacing(chain({ r_shoulder: fwd, l_shoulder: fwd }), 1000))).toBeLessThan(0.5);
  });
});
