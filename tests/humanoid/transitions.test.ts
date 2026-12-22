// Transitions (docs/transitions.md): a beat's return to rest and the next beat's move are composed, not sequential;
// jumps are staged physically.
import { describe, expect, it } from 'vitest';
import { Quaternion } from 'three';
import { compileClipDetailed, DEMO_DECISIONS, eulerToQuat, fkFull, getPose, JUMP_CROUCH, JUMP_RISE_MS, JUMP_STAGING, sampleClip, type CompiledPoseKey } from '../../src/humanoid/index.js';
import { makeDecision } from '../../src/humanoid/demo.js';
import { settleLegs, trimAirborneEnd, type SegFrame } from '../../src/humanoid/motionlib/adapt.js';
import { composePose, DEFAULT_POSE } from '../../src/humanoid/index.js';
import type { JointPose } from '../../src/humanoid/skeleton.js';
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

describe('jump landings: absorb, then stand back up slowly (CMU landings)', () => {
  const jumpLast = () => {
    const d = makeDecision('jump for joy', [
      { phrase: 'crouches', legs: 'crouch', spine: 'lean_forward', left_arm: 'swing_back', right_arm: 'swing_back', hold: 'none' },
      { phrase: 'jumps', legs: 'jump_tuck', root: 'hop', left_arm: 'fist_pump', right_arm: 'fist_pump', head: 'look_up', hold: 'short' },
    ]);
    d.beats[1].returnToRest = true;
    return d;
  };
  const c = compileClipDetailed(jumpLast(), OPTS).clip;
  const k = keysOf(c);
  const land = k.find((x) => x.role === 'land')!;
  const ret = k.find((x) => x.role === 'return' && x.beatIndex === 1)!;
  const at = (t: number) => { const s = sampleClip(c, t); return { y: fkFull(s.joints, s.root).pos.hips.y, knee: s.joints.l_knee[0], sh: s.joints.l_shoulder }; };
  it('the pelvis rises from the landing bend over ~JUMP_RISE_MS, not in 200 ms (half-way no sooner than 200 ms, 90% no sooner than 400 ms)', () => {
    const low = at(land.tMs).y, stand = at(c.durationMs).y;
    expect(stand - low).toBeGreaterThan(0.04);
    const reach = (q: number) => { for (let t = land.tMs; t <= c.durationMs; t += 10) if (at(t).y - low >= q * (stand - low)) return t - land.tMs; return Infinity; };
    expect(reach(0.5)).toBeGreaterThanOrEqual(200);
    expect(reach(0.9)).toBeGreaterThanOrEqual(400);
    expect(reach(0.98)).toBeLessThanOrEqual(JUMP_RISE_MS + 50);
    // the knees are still bent well after touch-down, straight at the end
    expect(at(land.tMs + 250).knee).toBeGreaterThan(20);
    expect(at(ret.tMs).knee).toBeLessThan(5);
  });
  it('the arms start coming down while the legs are still rising, and the rise has no stop or jump in speed', () => {
    const shDeg = (t: number) => ang(at(t).sh as number[], at(land.tMs).sh as number[]);
    expect(shDeg(land.tMs + JUMP_RISE_MS * 0.6)).toBeGreaterThan(10);
    const ys: number[] = [];
    for (let t = land.tMs + 50; t <= land.tMs + JUMP_RISE_MS; t += 1000 / 60) ys.push(at(t).y);
    const acc = ys.slice(2).map((y, i) => Math.abs(y - 2 * ys[i + 1] + ys[i]) * 3600);
    expect(Math.max(...acc)).toBeLessThan(4);
    expect(ret.tMs).toBeGreaterThan(land.tMs + JUMP_RISE_MS);
  });
});

describe('recorded jumps: no float-down, stand up out of the landing (motionlib/adapt.ts)', () => {
  const stand = composePose(DEFAULT_POSE).joints;
  const bent = { ...composePose({ ...DEFAULT_POSE, legs: 'crouch' }).joints };
  it('a segment cut in the air ends at the bottom of its last landing', () => {
    const f = (lift: number, legs: JointPose): SegFrame => ({ joints: legs, dx: 0, dz: 0, yaw: 0, lift });
    const frames = [f(0, stand), f(0, stand), f(0, stand), f(0, bent), f(0, bent), f(0, stand), f(0.05, stand), f(0.1, stand)];
    const out = trimAirborneEnd(frames);
    expect(out.length).toBe(5);
    expect(out[out.length - 1].lift).toBe(0);
    expect(trimAirborneEnd(frames.slice(0, 6)).length).toBe(6);
  });
  it('settleLegs straightens a bent stance with the ankles where they were (horizontally) and the feet flat', () => {
    const s = settleLegs(bent, stand)!;
    expect(s).toBeDefined();
    expect(settleLegs(stand, stand)).toBeUndefined();
    const z = { x: 0, y: 0, z: 0, yaw: 0 };
    const a = fkFull(bent, z).pos, e = s(1), b = fkFull(e, z).pos;
    for (const k of ['l_ankle', 'r_ankle'] as const) expect(Math.hypot(a[k].x - b[k].x, a[k].z - b[k].z)).toBeLessThan(0.005);
    expect(Math.max(e.l_knee[0], e.r_knee[0])).toBeLessThan(10);
    expect(Math.abs(e.hips[0])).toBeLessThan(1);
  });
});
