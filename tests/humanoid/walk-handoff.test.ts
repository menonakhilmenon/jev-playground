// Lively stance foot hand-off inside walks (docs/walk.md): the stance placement (toe-out, offsets) changes only while a
// foot swings, so the planted feet do not slide at the walk's start and stop.
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { compileClip, sampleClip } from '../../src/humanoid/index.js';
import { FOOT_HEEL, FOOT_TOE, fkFull } from '../../src/humanoid/skeleton.js';
import { footHandoff } from '../../src/humanoid/lively/spec.js';
import type { HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const decision = {
  prompt: 'walk forward',
  plan: { prompt: 'walk forward', beats: [{ index: 0, phrase: 'walks four steps forward' }], source: 'llm' },
  beats: [{ beatIndex: 0, poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'step_right_forward' }, root: 'step_forward', steps: 4, tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1 }],
  confidence: 1,
  lively: { seed: 801, stance: 'hip_out_right', intensity: 'subtle', headTilt: 'level' },
} as unknown as SequenceDecision;

/** Summed horizontal drift (cm) of heel / toe points while on the floor (< 8 mm) in consecutive 10 ms samples. */
function plantedDrift(clip: HumanoidClip, t0: number, t1: number): number {
  let prev: Vector3[] | undefined, sum = 0;
  for (let t = t0; t <= t1; t += 10) {
    const s = sampleClip(clip, t);
    const f = fkFull(s.joints, s.root);
    const pts = (['l', 'r'] as const).flatMap((sd) => [FOOT_HEEL, FOOT_TOE].map((v) => new Vector3(...v).applyQuaternion(f.rot[`${sd}_ankle`]).add(f.pos[`${sd}_ankle`])));
    if (prev) pts.forEach((p, i) => { if (p.y < 0.008 && prev![i].y < 0.008) sum += Math.hypot(p.x - prev![i].x, p.z - prev![i].z) * 100; });
    prev = pts;
  }
  return sum;
}

describe('walk foot hand-off', () => {
  it('builds per-foot tracks that change only inside that foot\'s first and last swing', () => {
    const h = footHandoff([{ win: [100, 3000], swings: [
      { foot: 'r', t0: 300, t1: 760 }, { foot: 'l', t0: 875, t1: 1335 }, { foot: 'r', t0: 1450, t1: 1910 }, { foot: 'l', t0: 2025, t1: 2485 },
    ] }], () => 1);
    expect(h.win).toEqual([[100, 3000]]);
    expect(h.r).toEqual([[100, 1], [300, 1], [760, 0], [1450, 0], [1910, 1], [3000, 1]]);
    expect(h.l).toEqual([[100, 1], [875, 1], [1335, 0], [2025, 0], [2485, 1], [3000, 1]]);
  });

  it('keeps planted feet still at the walk start and stop', () => {
    const clip = compileClip(decision) as HumanoidClip & { lively?: { stance: { handoff?: unknown; feet0: unknown } } };
    expect(clip.lively?.stance.handoff).toBeDefined();
    const old = structuredClone(clip);
    delete old.lively!.stance.handoff;
    const on = plantedDrift(clip, 0, clip.durationMs), off = plantedDrift(old, 0, old.durationMs);
    // before: the placement faded with the stance gate while both feet were planted (~5 cm forward, 14 deg toe-out)
    expect(off).toBeGreaterThan(on * 1.6);
    expect(on).toBeLessThan(35);
  });
});
