// Played speed (docs/gen-bench.md "Played speed"): the pops of fast decided moves and the hard fails other lively
// seeds turned up, on their saved decisions (fixtures: bench decisions, the model's raw output and per-beat
// probabilities dropped, which compile ignores). Each fix passes with every switch on and with only its own switch on;
// with all of them off (the old clip) it fails.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { compileWithEdits } from '../../src/humanoid/critic/edits.js';
import { sampleTrace } from '../../src/humanoid/sample.js';
import { recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { PLAY_SPEED, composePose, playStretchOf } from '../../src/humanoid/compile.js';
import { levelAimedArms } from '../../src/humanoid/aim.js';
import { jointViolations } from '../../src/humanoid/anatomy/feasible.js';
import { restJoints, type JointPose } from '../../src/humanoid/skeleton.js';
import type { SequenceDecision } from '../../src/humanoid/types.js';

const FIX = JSON.parse(readFileSync('tests/humanoid/played-speed-fixtures.json', 'utf8')) as Record<string, { decision: SequenceDecision }>;
const SWITCHES = ['HUMANOID_PLAY_SPEED', 'HUMANOID_JUMP_CLEAR', 'HUMANOID_AIM_TWIST', 'HUMANOID_LAYER_CLEAR', 'HUMANOID_PLANTED_ARMS', 'HUMANOID_RUN_WORDS'];

/** All six switches off (the old clip), or all off but `keep`. */
function onlyOn(keep?: string): void { for (const s of SWITCHES) if (s !== keep) process.env[s] = '0'; }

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

describe('played speed', { timeout: 120000 }, () => {
  afterEach(() => { for (const s of SWITCHES) delete process.env[s]; });

  it("a jump's arm throw is timed to the flight: no pop, the arms through the crouch (celebrate_win@9102, seed 11)", () => {
    const on = fails(decision('celebrate_jump', 11));
    expect(on.smoothness).toBeUndefined();
    expect(on.limb_through_body).toBeUndefined();
    onlyOn('HUMANOID_PLAY_SPEED');
    expect(fails(decision('celebrate_jump', 11)).smoothness).toBeUndefined();
    onlyOn();
    expect(fails(decision('celebrate_jump', 11)).smoothness).toMatch(/l_wrist (pops|jerks)/);
  });

  it("a spin's landing into the guard takes the time its hands need (surprised_run@9101)", () => {
    expect(fails(decision('surprised_spin')).smoothness).toBeUndefined();
    onlyOn('HUMANOID_PLAY_SPEED');
    expect(fails(decision('surprised_spin')).smoothness).toBeUndefined();
    onlyOn();
    expect(fails(decision('surprised_spin')).smoothness).toMatch(/l_wrist pops/);
  });

  it('the stretch is per beat, bounded, and only where a joint is too fast', () => {
    process.env.HUMANOID_PLAY_SPEED = '0';
    const d = decision('surprised_spin');
    const clip = compileWithEdits(d) as Parameters<typeof playStretchOf>[0];
    const beats = clip.lively ? (d.beats.map((b) => ({ beatIndex: b.beatIndex, t0: 0, moveEnd: clip.durationMs, endT: clip.durationMs, legs: 'stand', head: 'neutral', root: 'stay', gait: false, airborne: false, target: restJoints(), cyclicHead: false })) as Parameters<typeof playStretchOf>[1]).slice(0, 1) : [];
    const st = playStretchOf(clip, beats, []);
    expect(st).toBeDefined();
    for (const v of Object.values(st!)) { expect(v).toBeGreaterThan(1); expect(v).toBeLessThanOrEqual(PLAY_SPEED.maxStretch); }
    expect(playStretchOf(clip, beats, [[0, clip.durationMs]])).toBeUndefined();
  });

  it("a jump's arm path out of the body at the take-off turns out from the crouch (celebrate_win@9101, seed 222)", () => {
    expect(fails(decision('celebrate_flip', 222)).limb_through_body).toBeUndefined();
    onlyOn('HUMANOID_JUMP_CLEAR');
    expect(fails(decision('celebrate_flip', 222)).limb_through_body).toBeUndefined();
    onlyOn();
    expect(fails(decision('celebrate_flip', 222)).limb_through_body).toMatch(/into the torso/);
  });

  it('a point back under a side bend keeps a legal twist (lava@9101, seed 11)', () => {
    expect(fails(decision('lava_point', 11)).anatomically_impossible).toBeUndefined();
    const poses = { spine: 'side_bend_right', right_arm: 'point_back', left_arm: 'point_forward' };
    const j = composePose(poses, []).joints as JointPose;
    const ex = (p: JointPose) => jointViolations({ r_shoulder: p.r_shoulder }, 0.5).reduce((m, v) => Math.max(m, v.excess), 0);
    const on = ex(levelAimedArms(j, poses));
    onlyOn('HUMANOID_AIM_TWIST');
    expect(fails(decision('lava_point', 11)).anatomically_impossible).toBeUndefined();
    onlyOn();
    expect(ex(levelAimedArms(j, poses))).toBeGreaterThan(on + 1);
    expect(fails(decision('lava_point', 11)).anatomically_impossible).toMatch(/impossible pose/);
  });

  it('the layers take no arm held close deeper into the torso (lava@9101, seed 222)', () => {
    // (with every switch on it passes; the layer guard alone takes the 6 cm to 4, the played-speed guard's longer flight
    // does the rest)
    expect(fails(decision('lava_held', 222)).limb_through_body).toBeUndefined();
    const cm = (s?: string) => +(s?.match(/passes (\d+) cm/)?.[1] ?? 0);
    onlyOn('HUMANOID_LAYER_CLEAR');
    const alone = cm(fails(decision('lava_held', 222)).limb_through_body);
    onlyOn();
    const old = fails(decision('lava_held', 222)).limb_through_body;
    expect(old).toMatch(/into the torso/);
    expect(alone).toBeLessThan(cm(old));
  });

  it("a planted move's arms take the anatomical path (story_hands@9101, seed 555555)", () => {
    const on = fails(decision('story_hands', 555555));
    expect(on.limb_through_body).toBeUndefined();
    expect(on.anatomically_impossible).toBeUndefined();
    onlyOn('HUMANOID_PLANTED_ARMS');
    expect(fails(decision('story_hands', 555555)).anatomically_impossible).toBeUndefined();
    onlyOn();
    expect(fails(decision('story_hands', 555555)).anatomically_impossible).toMatch(/impossible pose/);
  });

  it('a beat that hurries off runs (watch_hurry@9101)', () => {
    const run = (compileWithEdits(decision('watch_hurry')) as { run?: unknown[] }).run;
    expect(run?.length).toBe(1);
    process.env.HUMANOID_RUN_WORDS = '0';
    expect((compileWithEdits(decision('watch_hurry')) as { run?: unknown[] }).run).toBeUndefined();
  });

  it("a stretch that carries a key gap past a joint's range is not kept (story_hands@9101 q4-r3, seed 3333)", () => {
    const on = compileWithEdits(decision('story_keep', 3333));
    expect(fails(decision('story_keep', 3333)).anatomically_impossible).toBeUndefined();
    process.env.HUMANOID_PLAY_SPEED = '0';
    expect(compileWithEdits(decision('story_keep', 3333)).durationMs).toBe(on.durationMs);
  });
});
