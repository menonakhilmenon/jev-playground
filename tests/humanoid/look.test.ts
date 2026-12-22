// Looking / searching (docs/look.md): a look beat's own head turn is kept (the gaze layer no longer pulls a 65 deg
// look_left back to its ~30 deg away_left target), the head gets there first with a head-saccade-fast turn and the
// trunk follows late; a searching beat holds a series of fixations (not one look, not a sine-wave head shake).
// Fixtures: two UI-path decisions (tests/humanoid/look-fixtures.json, from out/look/base).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/index.js';
import { lookMetrics, lookTrace } from '../../scripts/look-metrics.js';
import type { SequenceDecision } from '../../src/humanoid/types.js';

const F: Record<string, { decision: SequenceDecision }> = JSON.parse(readFileSync('tests/humanoid/look-fixtures.json', 'utf8')).entries;

describe('look beats', () => {
  it('"look left and right": the head reaches the pose\'s own turn (>= 60 deg each way), fast, head before chest', { timeout: 20_000 }, () => {
    const c = compileClip(F.look_left_right.decision);
    const tr = lookTrace(c);
    const yaw = tr.map((x) => x.yaw);
    // old engine: +-36..40 deg (the away_left / away_right target, 30 deg, won over the 65 deg look_left pose)
    expect(Math.max(...yaw)).toBeGreaterThan(60);
    expect(Math.min(...yaw)).toBeLessThan(-60);
    const m = lookMetrics(c);
    // head-saccade-like turns (real 200-500 deg/s for 60-130 deg shifts; old ~290)
    expect(m.turnPk).toBeGreaterThan(330);
    expect(m.turnPk).toBeLessThan(550);
    // the head leads, the trunk follows: the chest turns some of the way (look-left yaw of the chest > 6 deg) and later
    expect(Math.max(...tr.map((x) => x.chestYaw))).toBeGreaterThan(6);
    const segs = c.lively!.gaze.segs.filter((s) => s.own);
    expect(segs.length).toBe(2);
    const t60 = tr.find((x) => x.yaw > 0.6 * Math.max(...yaw))!.t;
    const c60 = tr.find((x) => x.chestYaw > 0.6 * Math.max(...tr.map((y) => y.chestYaw)))!.t;
    expect(c60 - t60).toBeGreaterThan(60);
  });

  it('"search for something on the ground": the side-to-side beat is a series of held fixations with the head down', { timeout: 20_000 }, () => {
    const d = F.search_ground.decision;
    const c = compileClip(d);
    const scanBeat = d.beats.findIndex((b) => /side to side/.test(d.plan.script!.beats[b.beatIndex].action));
    expect(scanBeat).toBeGreaterThanOrEqual(0);
    // a nod picked for "searches the ground from side to side": the scan replaces its bobbing
    expect(d.beats[scanBeat].poses.head).toBe('nod');
    const tr = lookTrace(c);
    const m = lookMetrics(c);
    // old engine: 5 fixations, 21.8 deg yaw range (a nod, the head drifting back up to ~26 deg)
    expect(m.distinct).toBeGreaterThanOrEqual(6);
    expect(m.yawRange).toBeGreaterThan(45);
    expect(m.fixMed).toBeGreaterThanOrEqual(300);
    expect(m.fixMed).toBeLessThanOrEqual(900);
    // during the scan the head stays well down (>= 30 deg) while it sweeps both ways
    const scan = tr.filter((x) => x.t > 2200 && x.t < 4800);
    expect(Math.min(...scan.map((x) => x.pitch))).toBeGreaterThan(30);
    expect(Math.max(...scan.map((x) => x.yaw))).toBeGreaterThan(15);
    expect(Math.min(...scan.map((x) => x.yaw))).toBeLessThan(-15);
  });
});
