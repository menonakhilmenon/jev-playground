// Transitions (docs/transitions.md): a beat's return to rest and the next beat's move are composed, not sequential;
// jumps are staged physically.
import { describe, expect, it } from 'vitest';
import { Quaternion } from 'three';
import { compileClipDetailed, DEMO_DECISIONS, eulerToQuat, fkFull, getPose, JUMP_CROUCH, JUMP_STAGING, sampleClip, type CompiledPoseKey } from '../../src/humanoid/index.js';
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
const keysOf = (c: HumanoidClip) => c.keys as CompiledPoseKey[];

describe('phrase overlap: a return to rest flows into the next move', () => {
  const seq = compileClipDetailed(waveThenBow(), { ...OPTS, phraseOverlap: 0 }).clip;
  const ovl = compileClipDetailed(waveThenBow(), { ...OPTS, phraseOverlap: 0.75 }).clip;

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

describe('jumps: crouch, push-off, ballistic flight, landing bend', () => {
  const pelvis = (c: HumanoidClip) => {
    const ys: number[] = [];
    for (let t = 0; t <= c.durationMs; t += 1000 / 60) { const s = sampleClip(c, t); ys.push(fkFull(s.joints, s.root).pos.hips.y); }
    return ys;
  };
  const peakAcc = (ys: number[]) => Math.max(...ys.slice(2).map((y, i) => Math.abs(y - 2 * ys[i + 1] + ys[i]) * 3600));
  it('the pelvis never takes the old take-off / landing hits, the crouch is real-length, the flight follows gravity', () => {
    const d = DEMO_DECISIONS['jump-for-joy'];
    const phys = compileClipDetailed(d, OPTS).clip;
    JUMP_STAGING.physical = false;
    const old = compileClipDetailed(d, OPTS).clip;
    JUMP_STAGING.physical = true;
    expect(peakAcc(pelvis(old))).toBeGreaterThan(150);
    expect(peakAcc(pelvis(phys))).toBeLessThan(100);
    const k = keysOf(phys);
    const ant = k.find((x) => x.kind === 'anticipation' && x.beatIndex === 1)!;
    expect(ant.tMs - k[k.indexOf(ant) - 1].tMs).toBeGreaterThanOrEqual(JUMP_CROUCH.min - 1);
    // in the air (lift > 0 between take-off and touch-down) the pelvis decelerates at ~g
    const air = k.filter((x) => (x.lift ?? 0) > 0.02 && x.beatIndex === 1);
    expect(air.length).toBeGreaterThan(5);
    const t0 = air[0].tMs, t1 = air[air.length - 1].tMs;
    const ys = pelvis(phys);
    const acc: number[] = [];
    for (let i = Math.ceil(t0 / (1000 / 60)) + 2; i < Math.floor(t1 / (1000 / 60)) - 1; i++) acc.push((ys[i + 1] - 2 * ys[i] + ys[i - 1]) * 3600);
    const mean = acc.reduce((a, x) => a + x, 0) / acc.length;
    expect(mean).toBeLessThan(-6);
    expect(mean).toBeGreaterThan(-14);
  });
});
