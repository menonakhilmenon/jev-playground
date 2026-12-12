import { describe, expect, it } from 'vitest';
import { toWaapi } from '../../src/app/stage';
import { createMockBackend } from '../../src/app/mock';
import type { MetricsSnapshot, JudgeMessage } from '../../src/app/api';

describe('toWaapi', () => {
  it('builds a full transform per keyframe and interpolates missing components', () => {
    const kf = toWaapi([
      { offset: 0, opacity: 0, translateY: 20, easing: 'ease-out' },
      { offset: 0.5, scale: 1.2 },
      { offset: 1, opacity: 1, translateY: 0 },
    ]);
    expect(kf).toHaveLength(3);
    expect(kf[0]).toMatchObject({ offset: 0, opacity: 0, easing: 'ease-out', transform: 'translate(0px, 20px) scale(1) rotate(0deg)' });
    expect(kf[1]).toMatchObject({ offset: 0.5, opacity: 0.5, transform: 'translate(0px, 10px) scale(1.2) rotate(0deg)' });
    expect(kf[2]!.transform).toBe('translate(0px, 0px) scale(1) rotate(0deg)');
  });
  it('omits opacity when no keyframe sets it', () => {
    expect(toWaapi([{ offset: 0, rotate: 5 }, { offset: 1 }])[0]).not.toHaveProperty('opacity');
  });
});

describe('mock backend', () => {
  it('runs, streams a judge for the plan, and fast-forwards', async () => {
    const b = createMockBackend();
    const scenes = await b.getScenes();
    expect(scenes.length).toBeGreaterThan(2);
    const judges: JudgeMessage[] = [];
    const metrics: MetricsSnapshot[] = [];
    b.stream({ onJudge: (j) => judges.push(j), onMetrics: (m) => metrics.push(m) });
    const rec = await b.run({ sceneId: scenes[0]!.id, eventKind: 'click', targetIds: ['pay'], mode: 'decisions', system2: true });
    expect(rec.plan.tracks.every((t) => t.keyframes.length > 0)).toBe(true);
    expect(rec.judge).toBeUndefined();
    await new Promise((r) => setTimeout(r, 4500));
    expect(judges.some((j) => j.planId === rec.plan.id)).toBe(true);
    await b.fastForward(20);
    await new Promise((r) => setTimeout(r, 600));
    const last = metrics[metrics.length - 1]!;
    expect(last.fastForward).toMatchObject({ done: 20, total: 20, running: false });
    expect(last.series.reward.length).toBeGreaterThan(40);
    const cmp = await b.getCompare();
    expect(cmp.rows.map((r) => r.mode)).toEqual(['decisions', 'rules', 'llm']);
  }, 10000);
});
