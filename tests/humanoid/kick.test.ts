// Kicks (docs/kick.md): a kick legs pose is staged as a real kick (wind-up, snap, follow-through, the foot back down),
// not a pose held in the air until the clip ends.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BALL_STAGING } from '../../src/humanoid/ball.js';
import { compileClip, composePose, kickSide, KICK_STAGING } from '../../src/humanoid/compile.js';
import { makeDecision } from '../../src/humanoid/demo.js';
import { DEFAULT_POSE } from '../../src/humanoid/poses.js';
import { sampleClip } from '../../src/humanoid/sample.js';
import { contactPoints, fkFull } from '../../src/humanoid/skeleton.js';
import type { HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const DT = 1000 / 60;

/** Per 60 fps frame: the lowest heel / toe height of each foot, the right ankle position, the right hip angle. */
function track(clip: HumanoidClip) {
  const n = Math.floor(clip.durationMs / DT) + 1;
  return Array.from({ length: n }, (_, i) => {
    const s = sampleClip(clip, Math.min(clip.durationMs, i * DT));
    const f = fkFull(s.joints, s.root);
    const cp = contactPoints(f);
    const low = (side: 'l' | 'r') => Math.min(...cp.filter((p) => p.name === `${side}_heel` || p.name === `${side}_toe`).map((p) => p.y));
    return { t: i * DT, l: low('l'), r: low('r'), ankle: f.pos.r_ankle.clone(), lToe: cp.find((p) => p.name === 'l_toe')!, rHip: s.joints.r_hip[0] };
  });
}

/** Longest run (ms) with the right foot > 10 cm up and its ankle moving < 0.25 m/s: a leg held in the air. */
function frozenAirMs(fr: ReturnType<typeof track>): number {
  let run = 0, best = 0;
  for (let i = 1; i < fr.length; i++) {
    const v = fr[i].ankle.distanceTo(fr[i - 1].ankle) / (DT / 1000);
    run = fr[i].r > 0.1 && v < 0.25 ? run + DT : 0;
    best = Math.max(best, run);
  }
  return best;
}

function kickABall(first: string = 'stand'): SequenceDecision {
  const d = makeDecision('kick a ball', [
    { phrase: 'looks down to line up the kick', head: 'look_down', spine: 'lean_forward', legs: first, hold: 'short' },
    { phrase: 'kicks the ball forward with the right foot', head: 'look_down', spine: 'twist_left', left_arm: 'arm_out_side', right_arm: 'swing_back', legs: 'kick_right', tempo: 'snappy', easing: 'ease_out', hold: 'long' },
  ]);
  // the audit runs (out/audit-1222b kick_a_ball s1101 / s1103): the kick is the last beat, with a return to rest
  d.beats[1] = { ...d.beats[1], returnToRest: true, timing: { moveMs: 600, holdMs: 500 } };
  return d;
}

describe('kicks', () => {
  // the beat-level kick staging; a whole-clip ball kick (ball.ts) takes "kick a ball" over when it is on
  const ballWas = BALL_STAGING.on;
  beforeAll(() => { BALL_STAGING.on = false; });
  afterAll(() => { BALL_STAGING.on = ballWas; });

  it('the old staging held the kicking leg up until the clip ended (the audit freeze)', () => {
    KICK_STAGING.physical = false;
    try {
      const fr = track(compileClip(kickABall()));
      expect(fr[fr.length - 1].r).toBeGreaterThan(0.3);
      expect(frozenAirMs(fr)).toBeGreaterThan(1000);
    } finally {
      KICK_STAGING.physical = true;
    }
  });

  it('a kick winds up, snaps through, follows through and puts the foot back down (no leg held in the air)', () => {
    const fr = track(compileClip(kickABall()));
    expect(frozenAirMs(fr)).toBeLessThan(150);
    const up = fr.filter((f) => f.r > 0.1);
    expect(up.length * DT).toBeGreaterThan(200);
    expect(up.length * DT).toBeLessThan(700);
    // the foot is back on the floor well before the end, and stays there
    expect(fr[fr.length - 1].r).toBeLessThan(0.01);
    const ip = fr.reduce((b, f, i) => (f.rHip < fr[b].rHip ? i : b), 0);
    // follow-through: the hip flexes past the pose's 78 deg; wind-up: it swings back >= 8 deg in the 600 ms before
    expect(-fr[ip].rHip).toBeGreaterThan(80);
    const before = fr.slice(Math.max(0, ip - Math.round(600 / DT)), ip);
    expect(Math.max(...before.map((f) => f.rHip))).toBeGreaterThan(8);
    // the foot is down within ~250-400 ms of the peak (real kicks: 220-350 ms)
    const down = fr.findIndex((f, i) => i > ip && f.r < 0.1);
    expect((down - ip) * DT).toBeGreaterThan(150);
    expect((down - ip) * DT).toBeLessThan(450);
    // the support foot stays on the floor through the kick
    expect(Math.max(...fr.map((f) => f.l))).toBeLessThan(0.02);
  });

  it('a kick out of a crouch rises out of it and lands standing', () => {
    const fr = track(compileClip(kickABall('crouch')));
    expect(frozenAirMs(fr)).toBeLessThan(150);
    expect(fr[fr.length - 1].r).toBeLessThan(0.01);
    expect(Math.max(...fr.map((f) => f.l))).toBeLessThan(0.02);
  });

  it('kickSide: a kick pose has a kicking side; a lunge or a march step does not', () => {
    const legs = (name: string) => composePose({ ...DEFAULT_POSE, legs: name }).joints;
    expect(kickSide(legs('kick_right'))).toBe('r');
    for (const name of ['stand', 'lunge_left', 'lunge_right', 'march', 'crouch', 'step_left_forward']) expect(kickSide(legs(name)), name).toBeUndefined();
  });
});
