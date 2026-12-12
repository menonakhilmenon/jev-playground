import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  EVENT_KINDS, TEMPLATES, findOverlaps, generateEvent, generateEvents, generateScene, inBounds, sceneTemplate,
} from '../../src/data/generate';
import { beta, gaussian, int, mulberry32, pick, shuffle, weightedPick } from '../../src/data/prng';
import { buildBench } from '../../src/data/bench';
import { buildScenarios } from '../../src/data/scenarios';

describe('prng', () => {
  it('is deterministic and in [0,1)', () => {
    const a = mulberry32(123), b = mulberry32(123);
    for (let i = 0; i < 1000; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });
  it('helpers behave', () => {
    const r = mulberry32(5);
    for (let i = 0; i < 200; i++) {
      const v = int(r, 3, 6);
      expect(v).toBeGreaterThanOrEqual(3);
      expect(v).toBeLessThanOrEqual(6);
    }
    expect(['a', 'b']).toContain(pick(r, ['a', 'b']));
    expect(shuffle(r, [1, 2, 3, 4, 5]).sort()).toEqual([1, 2, 3, 4, 5]);
    const counts = { x: 0, y: 0 };
    for (let i = 0; i < 2000; i++) counts[weightedPick(r, [['x', 9], ['y', 1]] as const)]++;
    expect(counts.x / 2000).toBeGreaterThan(0.85);
    const bs = Array.from({ length: 2000 }, () => beta(r, 8, 2));
    expect(bs.reduce((a, b) => a + b, 0) / bs.length).toBeCloseTo(0.8, 1);
    expect(Number.isFinite(gaussian(r))).toBe(true);
  });
});

describe('generateScene', () => {
  it('is deterministic for a seed', () => {
    expect(generateScene(42)).toEqual(generateScene(42));
    expect(generateScene(42, { template: 'checkout_form' })).toEqual(generateScene(42, { template: 'checkout_form' }));
    expect(generateScene(42)).not.toEqual(generateScene(43));
  });

  it('produces non-overlapping, in-bounds boxes with exactly one important element', () => {
    for (let seed = 0; seed < 300; seed++) {
      for (const template of TEMPLATES) {
        const s = generateScene(seed, { template });
        expect(findOverlaps(s), `${s.id}`).toEqual([]);
        expect(inBounds(s), s.id).toBe(true);
        expect(s.elements.filter((e) => e.important).length, s.id).toBe(1);
        expect(new Set(s.elements.map((e) => e.id)).size).toBe(s.elements.length);
        expect(s.width).toBe(960);
        expect(s.height).toBe(600);
        expect(s.density).toBeGreaterThanOrEqual(0);
        expect(s.density).toBeLessThanOrEqual(1);
        expect(sceneTemplate(s)).toBe(template);
        for (const e of s.elements) expect(e.color).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
  });

  it('covers every template and tone, and density varies', () => {
    const scenes = Array.from({ length: 200 }, (_, i) => generateScene(i));
    expect(new Set(scenes.map((s) => sceneTemplate(s)))).toEqual(new Set(TEMPLATES));
    expect(new Set(scenes.map((s) => s.tone)).size).toBe(4);
    const d = scenes.map((s) => s.density);
    expect(Math.max(...d) - Math.min(...d)).toBeGreaterThan(0.3);
  });

  it('sparse vs dense options change element counts', () => {
    const sparse = generateScene(3, { template: 'dashboard_cards', density: 0 });
    const dense = generateScene(3, { template: 'dashboard_cards', density: 1 });
    expect(dense.elements.length).toBeGreaterThan(sparse.elements.length);
  });
});

describe('generateEvents', () => {
  it('is deterministic and targets existing elements', () => {
    const s = generateScene(9);
    expect(generateEvents(s, 1, 20)).toEqual(generateEvents(s, 1, 20));
    for (const e of generateEvents(s, 1, 50)) {
      expect(e.sceneId).toBe(s.id);
      expect(e.targetIds.length).toBeGreaterThan(0);
      for (const id of e.targetIds) expect(s.elements.some((el) => el.id === id)).toBe(true);
      expect(e.note).toBeTruthy();
    }
  });

  it('starts with enter and produces every event kind', () => {
    const kinds = new Set<string>();
    let rm = 0, total = 0;
    for (let seed = 0; seed < 60; seed++) {
      const s = generateScene(seed);
      const evs = generateEvents(s, seed, 20);
      expect(evs[0].kind).toBe('enter');
      for (const e of evs) {
        kinds.add(e.kind);
        total++;
        if (e.reducedMotion) rm++;
      }
    }
    expect(kinds).toEqual(new Set(EVENT_KINDS));
    expect(rm / total).toBeGreaterThan(0.06);
    expect(rm / total).toBeLessThan(0.14);
  });

  it('every kind is constructible on every template', () => {
    for (const template of TEMPLATES) {
      for (const kind of EVENT_KINDS) {
        const s = generateScene(11, { template });
        const e = generateEvent(s, kind, 1);
        expect(e.kind).toBe(kind);
        expect(e.targetIds.length).toBeGreaterThan(0);
      }
    }
  });

  it('targets the natural element for key events', () => {
    const s = generateScene(5, { template: 'checkout_form' });
    expect(generateEvent(s, 'success', 1).targetIds).toEqual(['pay_button']);
    const err = generateEvent(s, 'error', 1);
    expect(s.elements.find((e) => e.id === err.targetIds[0])!.role).toBe('input');
    const n = generateScene(5, { template: 'notification_list' });
    expect(n.elements.find((e) => e.id === generateEvent(n, 'exit', 1).targetIds[0])!.role).toBe('toast');
  });
});

describe('bench + scenarios', () => {
  it('bench spans all templates and kinds and matches data/bench.json', () => {
    const bench = buildBench(42, 100);
    expect(bench).toHaveLength(100);
    const combos = new Set(bench.map((b) => `${b.template}|${b.event.kind}`));
    expect(combos.size).toBe(TEMPLATES.length * EVENT_KINDS.length);
    const onDisk = JSON.parse(readFileSync(new URL('../../data/bench.json', import.meta.url), 'utf8'));
    expect(onDisk).toEqual(JSON.parse(JSON.stringify(bench)));
  });

  it('scenarios reference real elements and match data/scenarios.json', () => {
    const cases = buildScenarios();
    expect(cases.length).toBeGreaterThanOrEqual(30);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    for (const c of cases) {
      const ids = new Set(c.scene.elements.map((e) => e.id));
      expect(c.event.targetIds.length, c.id).toBeGreaterThan(0);
      for (const id of c.event.targetIds) expect(ids.has(id), `${c.id} target ${id}`).toBe(true);
      for (const id of c.expect.mustNotAnimate ?? []) {
        expect(ids.has(id), `${c.id} mustNotAnimate ${id}`).toBe(true);
        expect(c.event.targetIds).not.toContain(id);
      }
      expect(c.expect.categories.length).toBeGreaterThan(0);
      if (c.event.reducedMotion) expect(c.expect.maxIntensity).toBe('subtle');
      expect(findOverlaps(c.scene)).toEqual([]);
    }
    expect(cases.filter((c) => c.event.reducedMotion).length).toBeGreaterThanOrEqual(4);
    const onDisk = JSON.parse(readFileSync(new URL('../../data/scenarios.json', import.meta.url), 'utf8'));
    expect(onDisk).toEqual(JSON.parse(JSON.stringify(cases)));
  });
});
