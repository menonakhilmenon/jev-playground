// Iconic actions (docs/gen-bench.md "Iconic actions"): the writer and the card writer are told to stage the version of an
// action a typical viewer pictures, strokes in viewer-frame directions with their end height (HUMANOID_ICONIC_SCRIPT,
// HUMANOID_ICONIC_CARD); the fit reads a stroke's "from <place>" as its start (HUMANOID_STROKE_END) and "in front of the
// body" as the centre line (HUMANOID_STROKE_FRONT); the metric checks a stroke's end height and a straight-down path.
import { afterEach, describe, expect, it } from 'vitest';
import { ICONIC_SCRIPT_NOTE, SCRIPT_MODES, iconicScriptNote, scriptInstructions } from '../../src/humanoid/direct/script.js';
import { CARD_INSTRUCTIONS, ICONIC_CARD_NOTE, cardInstructions, normalizeCard, staleCard } from '../../src/humanoid/anchor/card.js';
import { PARSE_ALL, poseMeasures, scriptTargets } from '../../src/humanoid/judge/fidelity.js';
import { fitPose } from '../../src/humanoid/pose-fit.js';
import { composePose } from '../../src/humanoid/compile.js';
import { fkFull, type JointPose } from '../../src/humanoid/skeleton.js';
import type { BeatScript } from '../../src/humanoid/types.js';

const ENV = ['HUMANOID_ICONIC_SCRIPT', 'HUMANOID_ICONIC_CARD', 'HUMANOID_STROKE_END', 'HUMANOID_STROKE_FRONT'];
afterEach(() => { for (const k of ENV) delete process.env[k]; });
const beat = (body: Record<string, string>): BeatScript => ({ action: '', intent: '', emotion: null, startS: 0, endS: 1, holdS: 0, body } as unknown as BeatScript);
const ZERO = { x: 0, y: 0, z: 0, yaw: 0 };

describe('iconic actions', () => {
  it('adds the iconic notes to the writer and the card writer by default, and sends the old text with =0', () => {
    const fast = scriptInstructions(SCRIPT_MODES.fast);
    expect(fast.endsWith(iconicScriptNote())).toBe(true);
    expect(cardInstructions()).toBe(`${CARD_INSTRUCTIONS}\n\n${ICONIC_CARD_NOTE}`);
    process.env.HUMANOID_ICONIC_SCRIPT = '0';
    process.env.HUMANOID_ICONIC_CARD = '0';
    expect(scriptInstructions(SCRIPT_MODES.fast)).toBe(fast.slice(0, -(iconicScriptNote().length + 2)));
    expect(cardInstructions()).toBe(CARD_INSTRUCTIONS);
    expect(scriptInstructions({ instructions: 'v1', examples: false })).not.toContain('ICONIC');
  });

  it('sends the stroke bullet alone by default and both bullets with HUMANOID_ICONIC_SCRIPT=full', () => {
    const t = scriptInstructions(SCRIPT_MODES.fast);
    expect(t).toContain('- A stroke (a strike');
    expect(t).not.toContain('Stage the version of the action');
    process.env.HUMANOID_ICONIC_SCRIPT = 'full';
    expect(scriptInstructions(SCRIPT_MODES.fast).endsWith(ICONIC_SCRIPT_NOTE)).toBe(true);
  });

  it('writes an LLM card from before the note again; seeds and cards written with it are kept', () => {
    const raw = { name: 'Karate Chop', keyPoses: [{ id: 'chop', name: 'chop', right_arm: 'down' }] };
    const old = normalizeCard(raw, { source: 'llm' });
    const fresh = normalizeCard({ ...raw, iconic: true }, { source: 'llm' });
    expect(fresh.iconic).toBe(true);
    expect('iconic' in old).toBe(false);
    expect(staleCard(old)).toBe(true);
    expect(staleCard(fresh)).toBe(false);
    expect(staleCard(normalizeCard({ ...raw, source: 'seed' }))).toBe(false);
    process.env.HUMANOID_ICONIC_CARD = '0';
    expect(staleCard(old)).toBe(false);
  });

  it('reads a stroke "from above the head to waist height" as ending at the waist, with its end and a straight path', () => {
    const line = 'cut the flattened hand straight down from above the head to waist height in front of the body';
    const tg = (o?: Parameters<typeof scriptTargets>[1]) => scriptTargets([beat({ right_arm: line })], o)[0].targets;
    const all = tg();
    expect(all.find((t) => t.kind === 'height')?.text).toBe('waist');
    expect(all.map((t) => t.kind)).toEqual(expect.arrayContaining(['strokeDown', 'strokeEnd', 'strokeVertical', 'centre']));
    const old = tg({});
    expect(old.find((t) => t.kind === 'height')?.text).toBe('above the head');
    expect(old.some((t) => /^(?:strokeEnd|strokeVertical|centre)$/.test(t.kind))).toBe(false);
    expect(tg({ end: true }).some((t) => t.kind === 'centre')).toBe(false);
    expect(tg(PARSE_ALL).some((t) => t.kind === 'centre')).toBe(true);
  });

  it('checks the end height and the straight-down path on the stroke', () => {
    const t = scriptTargets([beat({ right_arm: 'chop the hand straight down to chest height' })])[0].targets;
    const end = t.find((x) => x.kind === 'strokeEnd')!, vert = t.find((x) => x.kind === 'strokeVertical')!;
    const p = composePose({ head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'reach_forward', legs: 'stand' } as never).joints as JointPose;
    const m = poseMeasures(p, ZERO);
    const y = fkFull(p, ZERO).pos;
    const ref = Object.fromEntries(Object.entries(y).map(([k, v]) => [k, v.y])) as never;
    const at = (endY: number, side0: number, side1: number) => ({ ...m, stroke: { r: { drop: 0.5, half: 0.5, side0, side1, endY, endRef: ref } } });
    expect(end.check(at(m.y.chest, 0.2, 0.18))).toBe(true);
    expect(end.check(at(m.y.hips - 0.05, 0.2, 0.18))).toBe(false);
    expect(vert.check(at(m.y.chest, 0.2, 0.18))).toBe(true);
    expect(vert.check(at(m.y.chest, 0.45, 0.0))).toBe(false);
  });

  it('fits a stroke\'s end pose to its end height, not to the place it starts from', () => {
    const p = composePose({ head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'reach_forward', legs: 'stand' } as never).joints as JointPose;
    const line = 'cut the hand straight down from above the head to waist height';
    const wy = (q: JointPose) => fkFull(q, ZERO).pos.r_wrist.y;
    const hips = fkFull(p, ZERO).pos.hips.y, head = fkFull(p, ZERO).pos.head.y;
    const on = fitPose(p, scriptTargets([beat({ right_arm: line })], { end: true })[0].targets).joints;
    const off = fitPose(p, scriptTargets([beat({ right_arm: line })], {})[0].targets).joints;
    expect(wy(on)).toBeLessThan(hips + 0.3);
    expect(wy(off)).toBeGreaterThan(head);
  });
  it('reads "in front of the shoulder" as a hand on its own side, in front of the shoulder line', () => {
    const t = (o?: Parameters<typeof scriptTargets>[1]) => scriptTargets([beat({ right_arm: 'raise the flat hand above the head in front of the right shoulder' })], o)[0].targets;
    const sl = t().find((x) => x.kind === 'shoulderLine')!;
    expect(sl).toBeTruthy();
    expect(t({ end: true }).some((x) => x.kind === 'shoulderLine')).toBe(false);
    expect(scriptTargets([beat({ right_arm: 'raise the hand to shoulder height in front of the body' })])[0].targets.some((x) => x.kind === 'shoulderLine')).toBe(false);
    const p = composePose({ head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'reach_forward', legs: 'stand' } as never).joints as JointPose;
    const m = poseMeasures(p, ZERO);
    expect(sl.check({ ...m, side: { ...m.side, r: 0.2 } })).toBe(true);
    expect(sl.check({ ...m, side: { ...m.side, r: 0.45 } })).toBe(false);
    expect(sl.check({ ...m, side: { ...m.side, r: -0.1 } })).toBe(false);
  });
});
