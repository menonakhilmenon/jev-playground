// Door interactions (door.ts, compile.ts doorSegment, props.ts doorObject / KEY_HAND, selfcorrect.ts doorPart,
// checks.ts door window). docs/door.md. With HUMANOID_DOOR=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { DOOR_STAGING, doorOf, doorRunOf } from '../../src/humanoid/door.js';
import { doorPart } from '../../src/humanoid/direct/selfcorrect.js';
import { doorMetrics } from '../../scripts/door-metrics.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);

// the router's picks in the UI-path runs (out/door/before, seed 5001)
const walk = decision('open a door and walk through', [
  beat(0, { head: 'look_right' }),
  beat(1, { head: 'look_right', spine: 'twist_right', right_arm: 'reach_forward' }),
  beat(2, { left_arm: 'swing_forward', right_arm: 'swing_forward', legs: 'march' }, { root: 'step_forward' } as Partial<BeatDecision>),
], ['looks toward the door', 'pushes the door open with the right hand', 'walks through the doorway']);
const pull = decision('pull a door open', [
  beat(0, { head: 'look_right', spine: 'lean_forward', right_arm: 'reach_forward' }),
  beat(1, { head: 'look_right', spine: 'lean_back', right_arm: 'cross_chest' }),
], ['reaches for the unseen door handle', 'pulls the door open with the right hand']);
const knock = decision('knock on a door', [
  beat(0, { head: 'look_right', spine: 'twist_right' }),
  beat(1, { head: 'look_right', spine: 'lean_forward', right_arm: 'reach_forward' }),
], ['turns toward the door and prepares to knock', 'knocks on the door three times with the right hand']);
const close = decision('close the door behind you', [
  beat(0, { right_arm: 'reach_forward' }),
  beat(1, { legs: 'march' }, { root: 'step_forward' } as Partial<BeatDecision>),
  beat(2, { right_arm: 'point_back' }),
], ['opens the door', 'walks through', 'closes the door behind']);
const lock = decision('lock the door with a key', [beat(0, { right_arm: 'reach_forward' })], ['turns the key in the lock']);

const T = 120_000;
const clips = new Map<string, HumanoidClip>();
const clipOf = (d: SequenceDecision) => { if (!clips.has(d.prompt)) clips.set(d.prompt, compileClip(d)); return clips.get(d.prompt)!; };
const m = (d: SequenceDecision) => doorMetrics(clipOf(d), d);
const nums = (s: string) => (s.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);

describe('door interactions (door.ts)', () => {
  it('reads door words and leaves look-alikes alone', () => {
    expect(DOOR_STAGING.on).toBe(true);
    expect(doorOf('open a door and walk through')).toMatchObject({ kind: 'open', through: true });
    expect(doorOf('push open a door')?.swing).toBe('push');
    expect(doorOf('pull a door open')?.swing).toBe('pull');
    expect(doorOf('knock on a door')?.kind).toBe('knock');
    expect(doorOf('knock three times on the door')?.raps).toBe(3);
    expect(doorOf('close the door behind you')).toMatchObject({ closeBehind: true, swing: 'push' });
    expect(doorOf('lock the door with a key')).toMatchObject({ kind: 'lock', through: false });
    expect(doorOf('unlock the front door')).toMatchObject({ kind: 'lock', unlock: true, through: true });
    expect(doorOf('open the door with your left hand')?.side).toBe('l');
    for (const p of ['door dash', 'open the door to new ideas', 'visit the neighbor next door', 'rush out the door', 'open a window', 'open the car door', 'open the fridge door', 'kick the door down', 'knock on wood', 'carry a box and open the door', 'behind closed doors', 'push a heavy door', 'pull the door']) expect(doorOf(p), p).toBeUndefined();
    expect(doorRunOf(walk)?.beats.length).toBe(3);
    expect(doorPart(walk, 1, 'right_arm')).toBe(true);
  });

  it('opens a push door with the hand on the handle and walks through clear of the leaf', () => {
    const x = m(walk);
    expect(x.door).toMatch(/^push /);
    const [mx] = nums(x.open);
    expect(mx).toBeGreaterThan(70);
    const [medCm, p90] = nums(x.hand);
    expect(medCm).toBeLessThan(1);
    expect(p90).toBeLessThan(3);
    expect(nums(x.pen)[0]).toBeLessThan(3);
    expect(x.through).toMatch(/thru/);
    expect(x.tier1).toBe('pass');
    const seats = (clipOf(walk) as { seats?: { kind: string }[] }).seats ?? [];
    expect(seats.some((s) => s.kind === 'door')).toBe(true);
  }, T);

  it('pulls a door toward the body, stepping back out of its sweep', () => {
    const x = m(pull);
    expect(x.door).toMatch(/^pull /);
    expect(nums(x.open)[0]).toBeGreaterThan(70);
    expect(nums(x.hand)[1]).toBeLessThan(3);
    expect(nums(x.pen)[0]).toBeLessThan(3);
    expect(x.through).toMatch(/thru/);
    expect(x.tier1).toBe('pass');
  }, T);

  it('knocks 2-4 times at head height, then opens', () => {
    const x = m(knock);
    expect(x.knocks).toBeGreaterThanOrEqual(3);
    expect(x.knocks).toBeLessThanOrEqual(6);
    expect(nums(x.open)[0]).toBeGreaterThan(70);
    expect(x.tier1).toBe('pass');
  }, T);

  it('closes the door behind: the leaf shut at the end', () => {
    const x = m(close);
    expect(x.open).toMatch(/shut$/);
    expect(nums(x.hand)[1]).toBeLessThan(3);
    expect(nums(x.pen)[0]).toBeLessThan(3);
    expect(x.tier1).toBe('pass');
  }, T);

  it('locks with a key: the door stays shut, a key in the hand', () => {
    const x = m(lock);
    expect(nums(x.open)[0]).toBeLessThan(2);
    const held = (clipOf(lock) as { held?: { object: string }[] }).held ?? [];
    expect(held.some((h) => h.object === 'key')).toBe(true);
    expect(x.tier1).toBe('pass');
  }, T);
});
