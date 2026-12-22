// Phrase overlap (docs/transitions.md): a beat's return to rest and the next beat's move are composed, not sequential.
import { describe, expect, it } from 'vitest';
import { Quaternion } from 'three';
import { compileClipDetailed, eulerToQuat, getPose, sampleClip, type CompiledPoseKey } from '../../src/humanoid/index.js';
import { makeDecision } from '../../src/humanoid/demo.js';
import { JOINTS, type HumanoidClip, type JointName } from '../../src/humanoid/types.js';

const waveThenBow = () => {
  const d = makeDecision('wave then bow', [
    { phrase: 'waves', right_arm: 'wave', hold: 'short' },
    { phrase: 'bows', spine: 'bow', head: 'look_down', tempo: 'slow', hold: 'short' },
  ]);
  d.beats[0].returnToRest = true;
  return d;
};
const ang = (a: number[], b: number[]) => {
  const qa = eulerToQuat(a as [number, number, number], new Quaternion()), qb = eulerToQuat(b as [number, number, number], new Quaternion());
  return (2 * Math.acos(Math.min(1, Math.abs(qa.dot(qb)))) * 180) / Math.PI;
};
const OPTS = { idle: 0, overlap: 0 } as const;

describe('phrase overlap: a return to rest flows into the next move', () => {
  const seq = compileClipDetailed(waveThenBow(), { ...OPTS, phraseOverlap: 0 }).clip;
  const ovl = compileClipDetailed(waveThenBow(), { ...OPTS, phraseOverlap: 0.75 }).clip;
  const keysOf = (c: HumanoidClip) => c.keys as CompiledPoseKey[];

  it('the bow starts while the arm is still coming down (sequential: only after the arm has landed)', () => {
    const restSh = getPose('right_arm', 'rest')!.joints.r_shoulder!;
    const uprightSp = getPose('spine', 'upright')!.joints.spine!;
    // sequential: every frame where the spine has left upright has the arm already at rest
    const moving = (c: HumanoidClip) => {
      let both = 0;
      for (let t = 0; t <= c.durationMs; t += 1000 / 60) {
        const s = sampleClip(c, t, { anatomy: false });
        if (ang(s.joints.spine, uprightSp) > 3 && ang(s.joints.r_shoulder, restSh) > 10) both++;
      }
      return both;
    };
    expect(moving(seq)).toBe(0);
    expect(moving(ovl)).toBeGreaterThan(5);
    expect(keysOf(ovl).some((k) => k.role === 'blend')).toBe(true);
    expect(keysOf(seq).some((k) => k.role === 'blend')).toBe(false);
  });

  it('same poses, shorter by the overlap, no pop in the composed window', () => {
    const arrive = (c: HumanoidClip) => keysOf(c).find((k) => k.beatIndex === 1 && k.kind === 'pose' && !k.role)!;
    for (const j of JOINTS) expect(ang(arrive(ovl).joints[j], arrive(seq).joints[j]), j).toBeLessThan(0.01);
    const retMs = (() => { const k = keysOf(seq), i = k.findIndex((x) => x.role === 'return'); return k[i].tMs - k[i - 1].tMs; })();
    expect(seq.durationMs - ovl.durationMs).toBeGreaterThan(0.7 * retMs);
    expect(seq.durationMs - ovl.durationMs).toBeLessThan(0.8 * retMs);
    // per-frame rotation stays small everywhere (60 fps): the composition is continuous
    let worst = 0;
    let prev = sampleClip(ovl, 0, { anatomy: false });
    for (let t = 1000 / 60; t <= ovl.durationMs; t += 1000 / 60) {
      const s = sampleClip(ovl, t, { anatomy: false });
      for (const j of JOINTS as readonly JointName[]) worst = Math.max(worst, ang(s.joints[j], prev.joints[j]));
      prev = s;
    }
    expect(worst).toBeLessThan(6);
  });

  it('beats without a return compile exactly as before', () => {
    const d = waveThenBow();
    d.beats[0].returnToRest = false;
    expect(compileClipDetailed(d, { ...OPTS, phraseOverlap: 0.75 }).clip).toEqual(compileClipDetailed(d, { ...OPTS, phraseOverlap: 0 }).clip);
  });
});
