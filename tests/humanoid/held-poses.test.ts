// docs/gen-bench.md "Held poses": the switches of that pass, each on and off.
import { afterEach, describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { getPose, poseMeta, resolvePoses } from '../../src/humanoid/poses.js';
import { makeDecision } from '../../src/humanoid/demo.js';
import { scriptMotionNote } from '../../src/humanoid/direct/script.js';

const saved: Record<string, string | undefined> = {};
function setEnv(k: string, v: string | undefined) {
  if (!(k in saved)) saved[k] = process.env[k];
  if (v === undefined) delete process.env[k]; else process.env[k] = v;
}
afterEach(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; delete saved[k]; } });

describe('HUMANOID_HOLD_PICK', () => {
  const promise = () => {
    const d = makeDecision('hand on heart', [
      { phrase: 'puts the hand on the heart', right_arm: 'hand_on_heart', spine: 'hunch' },
      { phrase: 'nods, keeping the hand on the heart', head: 'nod', right_arm: 'hand_on_heart', spine: 'hunch' },
    ]);
    d.beats[1].active = { right_arm: false, spine: false };
    return d;
  };
  it('an inactive part the decision picks posed again keeps its static pose', () => {
    expect(resolvePoses(promise().beats)[1]).toMatchObject({ right_arm: 'hand_on_heart', spine: 'hunch', head: 'nod' });
    setEnv('HUMANOID_HOLD_PICK', '0');
    expect(resolvePoses(promise().beats)[1]).toMatchObject({ right_arm: 'rest', spine: 'upright' });
  });
  it('the held pose is the previous one, also when the pick names another static pose', () => {
    const d = promise();
    d.beats[1].poses.right_arm = 'cross_chest';
    expect(resolvePoses(d.beats)[1].right_arm).toBe('hand_on_heart');
  });
  it('a rest pick, the first beat, a return to rest, a cyclic pose before it and the legs resolve as before', () => {
    const d = promise();
    d.beats[1].poses.right_arm = 'rest';
    expect(resolvePoses(d.beats)[1].right_arm).toBe('rest');
    const first = promise();
    first.beats[0].active = { right_arm: false };
    expect(resolvePoses(first.beats)[0].right_arm).toBe('rest');
    const back = promise();
    back.beats[0].returnToRest = true;
    expect(resolvePoses(back.beats)[1]).toMatchObject({ right_arm: 'rest', spine: 'upright' });
    const wave = makeDecision('w', [{ phrase: 'waves', right_arm: 'wave' }, { phrase: 'nods', head: 'nod', right_arm: 'point_forward' }]);
    wave.beats[1].active = { right_arm: false };
    expect(resolvePoses(wave.beats)[1].right_arm).toBe('rest');
    const legs = makeDecision('l', [{ phrase: 'kicks', legs: 'kick_right' }, { phrase: 'nods', head: 'nod', legs: 'kick_right' }]);
    legs.beats[1].active = { legs: false };
    expect(resolvePoses(legs.beats)[1].legs).toBe('stand');
  });
  it('an arm aimed at the previous beat (a reach, a point) is not held standing; on all fours a reach is', () => {
    const reach = makeDecision('r', [{ phrase: 'reaches', right_arm: 'reach_forward' }, { phrase: 'looks left', head: 'look_left', right_arm: 'reach_forward' }]);
    reach.beats[1].active = { right_arm: false };
    expect(resolvePoses(reach.beats)[1].right_arm).toBe('rest');
    const crawl = makeDecision('c', [{ phrase: 'crawls', legs: 'all_fours', right_arm: 'reach_forward' }, { phrase: 'looks left', head: 'look_left', legs: 'all_fours', right_arm: 'reach_forward' }]);
    crawl.beats[1].active = { right_arm: false };
    expect(resolvePoses(crawl.beats)[1].right_arm).toBe('reach_forward');
  });
  it('a beat that turns, plays a leg cycle or changes the legs does not hold (the arms go as before)', () => {
    const mk = (legs1: string, extra: Record<string, unknown> = {}) => {
      const d = makeDecision('t', [{ phrase: 'guards', legs: 'stand', right_arm: 'guard' }, { phrase: 'moves', legs: legs1, right_arm: 'guard' }]);
      d.beats[1].active = { right_arm: false };
      Object.assign(d.beats[1], extra);
      return resolvePoses(d.beats)[1].right_arm;
    };
    expect(mk('stand')).toBe('guard');
    expect(mk('stand', { root: 'turn_left', turnDeg: 180 })).toBe('rest');
    expect(mk('march')).toBe('rest');
    expect(mk('crouch')).toBe('rest');
  });
  it('the compiled clip keeps the hand on the heart through the second beat', () => {
    const on = compileClip(promise());
    setEnv('HUMANOID_HOLD_PICK', '0');
    const off = compileClip(promise());
    const elbow = (c: ReturnType<typeof compileClip>) => c.keys.find((k) => k.beatIndex === 1 && k.kind === 'pose')!.joints.r_elbow[0];
    expect(elbow(on)).toBeLessThan(-90); // bent: the palm on the chest
    expect(elbow(off)).toBeGreaterThan(-30); // relaxed to rest
  });
});

describe('HUMANOID_SHAKE_POSE', () => {
  it('the shake-out forearm comes up in front, with a bigger shake', () => {
    const on = getPose('left_arm', 'shake_out')!;
    setEnv('HUMANOID_SHAKE_POSE', '0');
    const off = getPose('left_arm', 'shake_out')!;
    expect(on.joints).not.toEqual(off.joints);
    expect(on.description).toBe(off.description);
    expect(Math.abs(on.cycle![0].amplitude)).toBeGreaterThan(Math.abs(off.cycle![0].amplitude));
    expect(getPose('right_arm', 'shake_out')!.joints).not.toEqual(on.joints);
  });
});

describe('HUMANOID_VOCAB2', () => {
  it('offers flex, swat, chin_up and jut_forward; a decision naming one always compiles', () => {
    const names = () => poseMeta().map((p) => `${p.part}:${p.name}`);
    for (const n of ['left_arm:flex', 'right_arm:swat', 'head:chin_up', 'head:jut_forward']) expect(names()).toContain(n);
    setEnv('HUMANOID_VOCAB2', '0');
    for (const n of ['left_arm:flex', 'right_arm:swat', 'head:chin_up', 'head:jut_forward']) expect(names()).not.toContain(n);
    expect(getPose('left_arm', 'flex')).toBeDefined();
    const c = compileClip(makeDecision('flex', [{ phrase: 'flexes both arms', left_arm: 'flex', right_arm: 'flex', head: 'chin_up' }]));
    expect(c.keys.length).toBeGreaterThan(2);
  });
});

describe('writer switches', () => {
  it('HUMANOID_WRITE_REPEAT: the repeating poses repeat; =0 the old line', () => {
    expect(scriptMotionNote()).toMatch(/A foot tap, a knee bounce, a sway, shaking the hands out and flapping are repeating poses/);
    setEnv('HUMANOID_WRITE_REPEAT', '0');
    expect(scriptMotionNote()).toMatch(/A repeated move the vocabulary has no repeating pose for \(a foot tap, a bounce, a sway, a stomp\)/);
  });
  it('HUMANOID_WRITE_BIPED (opt-in): =1 two-legged animals stay on their feet; by default not said', () => {
    expect(scriptMotionNote()).not.toMatch(/two-legged/);
    setEnv('HUMANOID_WRITE_BIPED', '1');
    expect(scriptMotionNote()).toMatch(/A two-legged animal .* never on all fours/);
  });
});
