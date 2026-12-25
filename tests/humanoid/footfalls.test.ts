// Footfalls (docs/gen-bench.md "Footfalls"): the foot lock keeps planted feet on their spots on a generic clip and
// steps them when the pose moves them (footlock.ts); a running beat runs (gait.ts RunGait: flights, planted stance feet).
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { compileClipDetailed } from '../../src/humanoid/compile.js';
import { makeDecision } from '../../src/humanoid/demo.js';
import { sampleClip, footLockPlanOf, type LaggedClip } from '../../src/humanoid/sample.js';
import { fk, fkFull, restJoints } from '../../src/humanoid/skeleton.js';
import { planGait, RUN_GAIT } from '../../src/humanoid/gait.js';
import { runHumanoidChecks } from '../../src/humanoid/judge/checks.js';
import { denseTrace } from '../../src/humanoid/realism/augment.js';
import type { SequenceDecision } from '../../src/humanoid/types.js';

const SCRIPT = JSON.parse(readFileSync('data/quality/decisions-script.json', 'utf8')).entries as Record<string, { decision: SequenceDecision }>;
const LIVELY = { seed: 9101, stance: 'hip_out_right', intensity: 'subtle', headTilt: 'slight' };

/** Stand, then a wide stance with the arms up (the blend slid both feet ~13 cm apart), then a hold. */
function wideWave(): SequenceDecision {
  const d = makeDecision('plant your feet wide and raise your arms', [
    { phrase: 'stands ready' },
    { phrase: 'plants the feet wide and throws both arms up', legs: 'stand_wide', left_arm: 'raise_overhead', right_arm: 'raise_overhead', hold: 'long' },
  ]);
  (d as { lively?: unknown }).lively = LIVELY;
  return d;
}

/** Each foot's largest horizontal drift while on the floor (within 2 cm of its standing height), over runs on the floor. */
function plantedDrift(clip: LaggedClip): number {
  let worst = 0;
  const stand = (() => { const w = fk(sampleClip(clip, 0).joints, sampleClip(clip, 0).root); return Math.min(w.l_ankle[1], w.r_ankle[1]); })();
  for (const a of ['l_ankle', 'r_ankle'] as const) {
    let anchor: number[] | undefined;
    for (let t = 0; t <= clip.durationMs; t += 1000 / 30) {
      const s = sampleClip(clip, t);
      const p = fk(s.joints, s.root)[a];
      if (p[1] > stand + 0.02) { anchor = undefined; continue; }
      if (!anchor) anchor = p;
      worst = Math.max(worst, Math.hypot(p[0] - anchor[0], p[2] - anchor[2]));
    }
  }
  return worst;
}

describe('foot lock', () => {
  afterEach(() => { delete process.env.HUMANOID_FOOTLOCK; });

  it('is on for a generic clip and off with HUMANOID_FOOTLOCK=0', () => {
    expect((compileClipDetailed(wideWave()).clip as LaggedClip).footlock).toBeDefined();
    process.env.HUMANOID_FOOTLOCK = '0';
    expect((compileClipDetailed(wideWave()).clip as LaggedClip).footlock).toBeUndefined();
  });

  it('a widening stance steps each foot out (lifted, one at a time) instead of sliding it', () => {
    process.env.HUMANOID_FOOTLOCK = '0';
    const off = compileClipDetailed(wideWave()).clip as LaggedClip;
    delete process.env.HUMANOID_FOOTLOCK;
    const on = compileClipDetailed(wideWave()).clip as LaggedClip;
    expect(plantedDrift(off)).toBeGreaterThan(0.08);
    // the stance feet stay on their spots (the release back to the pose at a lift-off moves them < 3 cm)
    expect(plantedDrift(on)).toBeLessThan(0.035);
    const plan = footLockPlanOf(on, on.footlock!);
    expect(plan.steps.length).toBeGreaterThanOrEqual(2);
    expect(new Set(plan.steps.map((s) => s.foot)).size).toBe(2);
    // never both feet at once
    const st = [...plan.steps].sort((a, b) => a.t0 - b.t0);
    for (let i = 1; i < st.length; i++) expect(st[i].t0).toBeGreaterThanOrEqual(st[i - 1].t1);
    // mid-step the stepping foot is off the floor
    const s0 = st[0];
    const mid = sampleClip(on, (s0.t0 + s0.t1) / 2);
    const w = fk(mid.joints, mid.root);
    const other = s0.foot === 'l' ? 'r' : 'l';
    expect(w[`${s0.foot}_ankle`][1] - w[`${other}_ankle`][1]).toBeGreaterThan(0.025);
    // and the judge's foot_sliding passes
    const t1 = runHumanoidChecks(on, denseTrace(on), wideWave());
    expect(t1.find((c) => c.name === 'foot_sliding')?.pass).toBe(true);
  });
});

describe('run gait', () => {
  const stand = restJoints();
  const base = { x: 0, z: 0, yaw: 0 };
  const run = () => planGait({ move: 'step_forward', startJoints: stand, startBase: base, target: stand, steps: 6, strideM: 0.9, turnDeg: 0, stepMs: 325, upperMs: 400, lead: 'l', swing: { l: true, r: true }, run: RUN_GAIT });

  it('has flights between the running steps, both feet off the floor', () => {
    const p = run();
    expect(p.flights!.length).toBeGreaterThanOrEqual(3);
    for (const f of p.flights!) {
      expect(f.t1 - f.t0).toBeGreaterThan(50);
      // mid-flight the frame is lifted off the floor (its lowest point above it)
      const t = (f.t0 + f.t1) / 2;
      const fr = p.frames.reduce((a, b) => (Math.abs(b.tMs - t) < Math.abs(a.tMs - t) ? b : a));
      expect(fr.lift ?? 0).toBeGreaterThan(0.005);
    }
    // faster than a walk: ~2.5 m/s over the run
    expect(p.endBase.z / (p.durationMs / 1000)).toBeGreaterThan(1.8);
  });

  it('keeps each stance foot planted (no slide) and puts a flight in the compiled run', () => {
    const p = run();
    // the stance foot's spot: the footstep it landed on stays put until its heel-off
    for (const st of p.stance.filter((x) => x.t1 - x.t0 > 80)) {
      const fs = st.foot === 'l' ? 'l_ankle' : 'r_ankle';
      const inWin = p.frames.filter((f) => f.tMs >= st.t0 + 40 && f.tMs <= st.t1);
      if (inWin.length < 2) continue;
      const pos = inWin.map((f) => fkFull(f.joints, { x: f.base.x, y: 0, z: f.base.z, yaw: f.base.yaw }).pos[fs]);
      const drift = Math.max(...pos.map((q) => Math.hypot(q.x - pos[0].x, q.z - pos[0].z)));
      expect(drift).toBeLessThan(0.02);
    }
  });

  it('a "runs away" beat compiles as a run (clip.run with flights) the judge passes; HUMANOID_RUN=0 walks', () => {
    const d = structuredClone(SCRIPT['bandai_walk_normal'].decision) as SequenceDecision;
    (d as { lively?: unknown }).lively = LIVELY;
    const bi = d.beats.findIndex((b) => b.root === 'step_forward');
    expect(bi).toBeGreaterThanOrEqual(0);
    d.beats[bi] = { ...d.beats[bi], steps: 6, tempo: 'snappy' };
    const sb = d.plan.script?.beats[d.beats[bi].beatIndex];
    if (sb) sb.action = 'runs away for six quick steps';
    else d.plan.beats.find((x) => x.index === d.beats[bi].beatIndex)!.phrase = 'runs away for six quick steps';
    const clip = compileClipDetailed(d).clip as LaggedClip & { run?: { t0: number; t1: number; air: [number, number][] }[] };
    expect(clip.run?.length).toBe(1);
    expect(clip.run![0].air.length).toBeGreaterThanOrEqual(3);
    // in a flight both ankles are off the floor
    const [a, b] = clip.run![0].air[1];
    const s = sampleClip(clip, (a + b) / 2);
    const w = fk(s.joints, s.root);
    const st = fk(sampleClip(clip, 0).joints, sampleClip(clip, 0).root);
    expect(Math.min(w.l_ankle[1], w.r_ankle[1])).toBeGreaterThan(Math.min(st.l_ankle[1], st.r_ankle[1]) + 0.02);
    const t1 = runHumanoidChecks(clip, denseTrace(clip), d);
    for (const n of ['feet_grounded', 'foot_sliding', 'floor_penetration']) expect(t1.find((c) => c.name === n)?.pass, n).toBe(true);
    process.env.HUMANOID_RUN = '0';
    try { expect((compileClipDetailed(d).clip as { run?: unknown }).run).toBeUndefined(); } finally { delete process.env.HUMANOID_RUN; }
  });
});
