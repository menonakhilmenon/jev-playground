// Forward-walk push-off and pelvis height (docs/walk.md, change 2): the trailing heel rises before the other foot's
// heel strike, the trailing knee is flexed (not straight) by then, and the pelvis has no V-shaped drop at the strike.
import { describe, expect, it } from 'vitest';
import { GAIT_HEEL_RISE, GAIT_PELVIS_ACC, planGait } from '../../src/humanoid/gait.js';
import { fkFull, groundOffset, restJoints } from '../../src/humanoid/skeleton.js';

const plan = () => planGait({
  move: 'step_forward', startJoints: restJoints(), startBase: { x: 0, z: 0, yaw: 0 }, target: restJoints(), steps: 6,
  strideM: 0.66, turnDeg: 0, stepMs: 575, upperMs: 400, lead: 'l', swing: { l: true, r: true },
});

describe('walk push-off', () => {
  it('defaults are on', () => {
    expect(GAIT_HEEL_RISE).toBeGreaterThan(0.1);
    expect(GAIT_PELVIS_ACC).toBeGreaterThan(0);
  });

  it('the trailing heel is up and its knee flexed at the other foot\'s heel strike (steady steps)', () => {
    const p = plan();
    const at = (t: number) => p.frames.reduce((a, f) => (Math.abs(f.tMs - t) < Math.abs(a.tMs - t) ? f : a));
    for (const fs of p.footsteps.slice(1, -2)) {
      const f = at(fs.landMs);
      const trail = fs.foot === 'l' ? 'r' : 'l';
      const k = fkFull(f.joints, { x: f.base.x, y: 0, z: f.base.z, yaw: f.base.yaw });
      // heel-off: the trailing ankle is above its flat height relative to the landing ankle
      expect(k.pos[`${trail}_ankle`].y - k.pos[`${fs.foot}_ankle`].y, `step at ${fs.landMs}`).toBeGreaterThan(0.025);
      expect(f.joints[`${trail}_knee`][0], `step at ${fs.landMs}`).toBeGreaterThan(25);
    }
  });

  it('pelvis height has no jolt: vertical acceleration of the gait keys stays under ~10 m/s^2', () => {
    const p = plan();
    // the compiler grounds each key (lowest contact on the floor): pelvis height = hips y + that ground offset
    const root = p.frames.map((f) => {
      const r = { x: f.base.x, y: 0, z: f.base.z, yaw: f.base.yaw };
      return fkFull(f.joints, r).pos.hips.y + groundOffset(f.joints, r);
    });
    const dt = 0.04;
    let worst = 0;
    for (let i = 3; i < root.length - 4; i++) worst = Math.max(worst, Math.abs(root[i + 1] - 2 * root[i] + root[i - 1]) / (dt * dt));
    expect(worst).toBeLessThan(10);
  });
});
