// Smooth clearance (docs/gen-bench.md "Smooth clearance"): the hard fails left after the clearance pass and the fast
// hand paths of hops, spins and clearance keys, on their saved decisions (fixtures: bench decisions, the model's raw
// output and per-beat probabilities dropped, which compile ignores). Each fix passes, and its switch brings the old
// clip back.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { compileWithEdits } from '../../src/humanoid/critic/edits.js';
import { sampleClip, sampleTrace } from '../../src/humanoid/sample.js';
import { recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { startFromPose } from '../../src/humanoid/compile.js';
import { restJoints } from '../../src/humanoid/skeleton.js';
import type { SequenceDecision } from '../../src/humanoid/types.js';

const FIX = JSON.parse(readFileSync('tests/humanoid/smooth-clearance-fixtures.json', 'utf8')) as Record<string, { decision: SequenceDecision }>;
const SWITCHES = ['HUMANOID_PLAY_SPEED', 'HUMANOID_GAIT_CLEAR', 'HUMANOID_MID_RANGE', 'HUMANOID_IDLE_RANGE', 'HUMANOID_TRUNK_LAG', 'HUMANOID_LOCK_REACH', 'HUMANOID_START_FROM', 'HUMANOID_HOP_FLIGHT', 'HUMANOID_SPIN_ARMS', 'HUMANOID_CLEAR_SMOOTH', 'HUMANOID_IDLE_GATE', 'HUMANOID_TUCK_AIR', 'HUMANOID_HOLD_PICK', 'HUMANOID_PART_TIME'];

function decision(name: string, seed?: number): SequenceDecision {
  const d = structuredClone(FIX[name].decision) as SequenceDecision & { lively?: { seed: number } };
  if (seed !== undefined) d.lively!.seed = seed;
  return d;
}
function fails(d: SequenceDecision): Record<string, string> {
  const clip = compileWithEdits(d);
  const out: Record<string, string> = {};
  for (const r of runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d)) if (!r.pass) out[r.name] = r.detail ?? '';
  return out;
}
/** The hands' peak speed (m/s) on the judge's 30 fps trace. */
function wristPeak(d: SequenceDecision): number {
  const clip = compileWithEdits(d);
  const S = sampleTrace(clip, recommendedSampleCount(clip)).samples;
  let pk = 0;
  for (let i = 1; i < S.length; i++) {
    const dt = (S[i].t - S[i - 1].t) / 1000;
    if (dt > 0) for (const j of ['l_wrist', 'r_wrist'] as const) pk = Math.max(pk, Math.hypot(S[i].world[j][0] - S[i - 1].world[j][0], S[i].world[j][1] - S[i - 1].world[j][1], S[i].world[j][2] - S[i - 1].world[j][2]) / dt);
  }
  return pk;
}

describe('smooth clearance', { timeout: 90000 }, () => {
  afterEach(() => { for (const s of SWITCHES) delete process.env[s]; });

  it("a run's upper-body blend out of an arm swung back turns the bent forearm out of the belly (surprised_run@9101)", () => {
    for (const seed of [undefined, 11]) expect(fails(decision('surprised_run', seed)).limb_through_body).toBeUndefined();
    process.env.HUMANOID_GAIT_CLEAR = '0';
    expect(fails(decision('surprised_run')).limb_through_body).toMatch(/into the torso/);
  });

  it("a step's and a hop's in-between keys stay in the shoulder's range (dance_free@9102, victory_dance@9102, lava@9101)", () => {
    expect(fails(decision('dance_free')).anatomically_impossible).toBeUndefined();
    expect(fails(decision('victory_dance', 555555)).anatomically_impossible).toBeUndefined();
    expect(fails(decision('lava', 11)).anatomically_impossible).toBeUndefined();
    process.env.HUMANOID_MID_RANGE = '0';
    expect(fails(decision('dance_free')).anatomically_impossible).toMatch(/impossible pose/);
    expect(fails(decision('victory_dance', 555555)).anatomically_impossible).toMatch(/impossible pose/);
    expect(fails(decision('lava', 11)).anatomically_impossible).toMatch(/impossible pose/);
  });

  it("the idle sway takes no shoulder past its twist range (lava@9101, seed 44444)", () => {
    expect(fails(decision('lava', 44444)).anatomically_impossible).toBeUndefined();
    process.env.HUMANOID_IDLE_RANGE = '0';
    // (the fixture is the clip before the trunk's own timing: with it the sway's shoulder stays in range anyway)
    process.env.HUMANOID_PART_TIME = '0';
    expect(fails(decision('lava', 44444)).anatomically_impossible).toMatch(/rotated/);
  });

  it("the trunk's lag backs off where it leans the chest into a hand held close (present_bounce@9102, seed 222)", () => {
    expect(fails(decision('present_bounce', 222)).limb_through_body).toBeUndefined();
    process.env.HUMANOID_TRUNK_LAG = '0';
    expect(fails(decision('present_bounce', 222)).limb_through_body).toMatch(/into the torso/);
  });

  it('a lock step back into a lunge keeps the foot on the floor (jig@9101, seed 222)', () => {
    for (const seed of [222, 44444]) expect(fails(decision('jig', seed)).floor_penetration).toBeUndefined();
    process.env.HUMANOID_LOCK_REACH = '0';
    expect(fails(decision('jig', 222)).floor_penetration).toMatch(/below the floor/);
  });

  it('a first beat that lifts the head from a droop starts in the droop (stretch_wake@9102)', () => {
    expect(fails(decision('stretch_wake')).timing).toBeUndefined();
    process.env.HUMANOID_START_FROM = '0';
    expect(fails(decision('stretch_wake')).timing).toMatch(/is dead/);
    delete process.env.HUMANOID_START_FROM;
    const rest = restJoints();
    expect(startFromPose(rest, 'raise the chin from a droop and look ahead', 'hold', 'neutral', 'upright')!.head[0]).toBeGreaterThan(rest.head[0] + 15);
    expect(startFromPose(rest, 'turn the head to the left', 'lean forward', 'look_left', 'lean_forward')).toBeUndefined();
    expect(startFromPose(rest, 'hold', 'uncurl slightly from a soft slump', 'neutral', 'upright')!.chest[0]).toBeGreaterThan(rest.chest[0] + 15);
  });

  it("the arm budget's stretch lengthens a hop's flight (jig@9101, seed 3333) and a spin brings the arms in sooner (surprised_run@9102)", () => {
    // (the played-speed retime would also slow the off arms' pops: docs/gen-bench.md "Played speed")
    process.env.HUMANOID_PLAY_SPEED = '0';
    const hop = wristPeak(decision('jig_hop', 3333)), spin = wristPeak(decision('whirl', 3333));
    process.env.HUMANOID_HOP_FLIGHT = '0';
    process.env.HUMANOID_SPIN_ARMS = '0';
    const hop0 = wristPeak(decision('jig_hop', 3333)), spin0 = wristPeak(decision('whirl', 3333));
    expect(hop).toBeLessThan(hop0 - 1.5);
    expect(spin).toBeLessThan(spin0 - 4);
  });

  it('a sampled clearance takes the gentlest of its candidates, as an arc or a key (monkey@9102, seed 11)', () => {
    process.env.HUMANOID_PLAY_SPEED = '0';
    // the fixture's clearance is between the dropped arms (with HUMANOID_HOLD_PICK the all-fours reach is held)
    process.env.HUMANOID_HOLD_PICK = '0';
    const d = decision('monkey_clear', 11);
    const pk = wristPeak(d);
    expect(fails(d).smoothness).toBeUndefined();
    process.env.HUMANOID_CLEAR_SMOOTH = '0';
    expect(wristPeak(d)).toBeGreaterThan(pk + 3);
    expect(fails(d).smoothness).toMatch(/m\/s/);
  });

  it("the idle weight shift fades out through a jump's take-off instead of switching off in a frame (monkey@9102)", () => {
    // (the jump as it was planned: a longer tuck flight, HUMANOID_TUCK_AIR, leaves the ungated shift less to cut)
    process.env.HUMANOID_TUCK_AIR = '0';
    // the most the root moves across the floor in 5 ms (the judge's 30 fps trace steps over the jump)
    const rootStep = (): number => {
      const clip = compileWithEdits(decision('monkey_jump'));
      let pk = 0, prev: { x: number; z: number } | null = null;
      for (let t = 0; t <= clip.durationMs; t += 5) { const r = sampleClip(clip, t).root; if (prev) pk = Math.max(pk, Math.hypot(r.x - prev.x, r.z - prev.z)); prev = r; }
      return pk;
    };
    expect(rootStep()).toBeLessThan(0.006);
    process.env.HUMANOID_IDLE_GATE = '0';
    expect(rootStep()).toBeGreaterThan(0.02);
    delete process.env.HUMANOID_IDLE_GATE;
    delete process.env.HUMANOID_TUCK_AIR;
    expect(rootStep()).toBeLessThan(0.006);
  });
});
