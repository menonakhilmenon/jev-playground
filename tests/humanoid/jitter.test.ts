// Jitter (docs/jitter.md): the metric (high-frequency share, pops), the C1 sampling of dense key chains and of
// clearance via keys, and the lively layer's gaze / stance continuity on the eval set.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { SAMPLING, sampleClip } from '../../src/humanoid/sample.js';
import { bandPower, findPops, sampleFrames as sampleWithAnatomy } from '../../src/humanoid/quality/jitter.js';

/** Raw key interpolation (the synthetic poses below need not be anatomically valid). */
const sampleFrames = (c: HumanoidClip, fps: number) => sampleWithAnatomy(c, fps, (t) => sampleClip(c, t, { anatomy: false }));
import { restJoints } from '../../src/humanoid/skeleton.js';
import type { HumanoidClip, PoseKey, SequenceDecision } from '../../src/humanoid/types.js';

const key = (tMs: number, elbow: number, easing = 'linear', extra: Partial<PoseKey> & { role?: string } = {}): PoseKey => {
  const joints = restJoints();
  joints.l_elbow = [elbow, 0, 0];
  return { tMs, beatIndex: 0, joints, root: { x: 0, y: 0.95, z: 0, yaw: 0 }, easing, kind: 'pose', ...extra };
};
const clipOf = (keys: PoseKey[]): HumanoidClip => ({ id: 't', prompt: 't', durationMs: keys[keys.length - 1].tMs, keys });
/** l_elbow angle (deg) sampled every `dt` ms. */
const elbowSeries = (c: HumanoidClip, dt = 1000 / 60) => {
  const out: number[] = [];
  for (let t = 0; t <= c.durationMs; t += dt) out.push(sampleClip(c, t, { anatomy: false }).joints.l_elbow[0]);
  return out;
};
/** Largest third difference (a velocity step shows up as a spike in it; a smooth curve stays small). */
const maxJerk = (x: number[]) => {
  let m = 0;
  for (let i = 8; i < x.length - 8; i++) m = Math.max(m, Math.abs(x[i] - 3 * x[i - 1] + 3 * x[i - 2] - x[i - 3]));
  return m;
};

describe('jitter metric', () => {
  it('bandPower puts a slow sine below the cut and noise above it', () => {
    const fps = 30, n = 120;
    const slow = Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * 1 * i) / fps));
    let s = 1;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) - 0.5;
    const noisy = slow.map((v) => v + 0.3 * rnd());
    const frac = (x: number[]) => { const [lo, hi] = bandPower(x, fps); return hi / (lo + hi); };
    expect(frac(slow)).toBeLessThan(0.02);
    expect(frac(noisy)).toBeGreaterThan(frac(slow) * 5);
  });

  it('findPops flags a velocity step and ignores a smooth move', () => {
    const smooth = clipOf([key(0, 0, 'ease_in_out'), key(1000, 90, 'linear')]);
    expect(findPops(sampleFrames(smooth, 60).s, 60).filter((p) => p.joint === 'l_elbow')).toEqual([]);
    // a constant-speed move that stops dead mid-clip: one velocity step
    const step = clipOf([key(0, 0, 'linear'), key(500, 90, 'linear'), key(1000, 90, 'linear')]);
    const pops = findPops(sampleFrames(step, 60).s, 60).filter((p) => p.joint === 'l_elbow');
    expect(pops.length).toBe(1);
    expect(Math.abs(pops[0].tMs - 500)).toBeLessThan(40);
  });
});

describe('dense key chains are interpolated C1', () => {
  // a 2 Hz sine sampled every 40 ms (a gait / dance chain)
  const chain = Array.from({ length: 26 }, (_, i) => key(i * 40, 40 + 30 * Math.sin((2 * Math.PI * 2 * i * 40) / 1000)));

  it('removes the velocity staircase of piecewise slerp', () => {
    const c1 = maxJerk(elbowSeries(clipOf(chain)));
    SAMPLING.denseC1 = false;
    try {
      const lin = maxJerk(elbowSeries(clipOf(chain)));
      expect(c1).toBeLessThan(lin * 0.6);
    } finally {
      SAMPLING.denseC1 = true;
    }
  });

  it('passes through every key and does not overshoot a hit (monotone)', () => {
    const keys = [key(0, 0), key(40, 30), key(80, 60), key(120, 60), key(160, 60)];
    const c = clipOf(keys);
    for (const k of keys) expect(sampleClip(c, k.tMs, { anatomy: false }).joints.l_elbow[0]).toBeCloseTo(k.joints.l_elbow[0], 4);
    for (let t = 0; t <= 160; t += 2) expect(sampleClip(c, t, { anatomy: false }).joints.l_elbow[0]).toBeLessThanOrEqual(60 + 1e-6);
  });

  it('a clearance via key is a waypoint: no velocity step through it', () => {
    const keys = [key(0, 0, 'ease_in_out'), key(300, 0, 'ease_in'), key(450, 50, 'ease_out', { role: 'clear' } as never), key(600, 100, 'linear'), key(900, 100)];
    const c = clipOf(keys);
    const pops = findPops(sampleFrames(c, 60).s, 60).filter((p) => p.joint === 'l_elbow' && p.tMs > 380 && p.tMs < 540);
    expect(pops.map((p) => `${p.tMs}:${Math.round(p.jump)}`)).toEqual([]);
  });
});

describe('lively layer continuity on the eval set', () => {
  const entries = JSON.parse(readFileSync('data/quality/decisions-defaults-final.json', 'utf8')).entries as Record<string, { decision: SequenceDecision }>;
  it('no head / neck pops from the gaze layer (first gaze segment, gaze-direction switch)', () => {
    // (the adjustable poses held off: on stretch_yawn the fitted upright trunk turns the head's descent round at the
    // beat boundary, a trunk change, not the gaze layer's; over the eval set head / neck pops stay 4 -> 4, all 323 -> 322)
    for (const k of ['HUMANOID_POSE_FIT', 'HUMANOID_TWIST_FIT']) process.env[k] = '0';
    for (const id of ['bandai_walk_sad', 'bandai_bow_tired', 'cmu_113_23_stretch_yawn']) {
      const c = compileClip(entries[id].decision);
      const pops = findPops(sampleFrames(c, 60).s, 60).filter((p) => p.joint === 'head' || p.joint === 'neck');
      expect(pops, id).toEqual([]);
    }
    for (const k of ['HUMANOID_POSE_FIT', 'HUMANOID_TWIST_FIT']) delete process.env[k];
  }, 30000);
});
