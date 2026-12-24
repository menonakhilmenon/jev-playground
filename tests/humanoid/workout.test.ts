// Pull-ups, the trampoline and lunges (workout.ts pullupProg / trampolineProg / lungeProg on floorwall.ts's run,
// compile.ts flwSegment, checks.ts flwBedGround, props.ts pullup_bar / trampoline through workoutprops.ts). docs/workout.md.
// With HUMANOID_PULLUP=0 / HUMANOID_TRAMPOLINE=0 / HUMANOID_LUNGE=0 the staging is off and these fail.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/compile.js';
import { flwOf, flwRunOf, type ClipFlw } from '../../src/humanoid/floorwall.js';
import { LUNGE_STAGING, PULLUP_STAGING, TRAMPOLINE_STAGING } from '../../src/humanoid/workout.js';
import { bedTop, dipAt } from '../../src/humanoid/workoutprops.js';
import { flwPart } from '../../src/humanoid/direct/selfcorrect.js';
import { workoutMetrics } from '../../scripts/workout-metrics.js';
import type { BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const beat = (i: number, poses: Partial<Record<BodyPart, string>>, extra: Partial<BeatDecision> = {}): BeatDecision => ({
  beatIndex: i,
  poses: { head: 'neutral', spine: 'upright', left_arm: 'rest', right_arm: 'rest', legs: 'stand', ...poses },
  root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 1, ...extra,
} as BeatDecision);
const decision = (prompt: string, beats: BeatDecision[], actions: string[]): SequenceDecision => ({
  prompt, plan: { prompt, beats: beats.map((b, k) => ({ index: b.beatIndex, phrase: actions[k] })), source: 'rules', script: { beats: actions.map((a) => ({ action: a })) } }, beats, source: 'rules', confidence: 1,
} as unknown as SequenceDecision);
const t = (moveMs: number, holdMs: number) => ({ timing: { moveMs, holdMs } });

// the planner's kind of beats in the UI-path runs (out/gym2/before, seed 8401; its own pose names swapped for stock ones)
const pull = (prompt: string) => decision(prompt, [
  beat(0, { head: 'look_up', left_arm: 'raise_overhead', right_arm: 'raise_overhead' }, t(900, 300)),
  beat(1, { head: 'look_up', spine: 'proud_chest', left_arm: 'raise_overhead', right_arm: 'raise_overhead' }, t(900, 400)),
  beat(2, {}, t(900, 800)),
], ['reaches up and grips an imaginary bar', 'pulls up, lowers, and repeats once', 'releases the imaginary bar and settles']);
const tramp = (prompt: string) => decision(prompt, [
  beat(0, { head: 'look_up', spine: 'lean_forward', left_arm: 'raise_overhead', right_arm: 'raise_overhead', legs: 'squat' }, { ...t(700, 300), root: 'hop' }),
  beat(1, { head: 'nod', legs: 'jump_tuck' }, { ...t(1200, 1800), root: 'hop' }),
], ['bends and springs into a trampoline jump', 'bounces repeatedly in place']);
const lunge = (prompt: string) => decision(prompt, [
  beat(0, { legs: 'lunge_left' }, t(1000, 500)),
  beat(1, { legs: 'lunge_right' }, t(1500, 500)),
], ['lunges forward on the left leg', 'returns to standing and lunges forward on the right leg']);
const flwOfClip = (c: HumanoidClip) => (c as { floorwall?: ClipFlw[] }).floorwall?.[0];
type SeatRec = { kind: string; x: number; z: number; flw?: { h?: number; w?: number; d?: number; dips?: number[][] } };
const seatsOf = (c: HumanoidClip) => ((c as { seats?: SeatRec[] }).seats ?? []);
const judged = (m: { tier1: string; smooth: string; balance: string; grounded: string; sliding: string; timing: string; failDetail: string }) => {
  expect(m.tier1, m.failDetail).toBe('pass');
  for (const k of ['smooth', 'balance', 'grounded', 'sliding', 'timing'] as const) expect(m[k], `${k}: ${m.failDetail}`).toBe('pass');
};

describe('workout words', () => {
  it('names pull-ups (and chin-ups: underhand, the count), the trampoline (a tuck, a park) and lunges (walking, reverse, the arms, the count)', () => {
    for (const p of ['do pull-ups on a bar', 'do pull-ups', 'pull-ups', 'do pullups', 'do 5 pull ups', 'pull yourself up on a bar', 'do chin-ups', 'chin-ups', 'do a chin up', 'do pull-ups on a doorframe bar'])
      expect(flwOf(p)?.kind, p).toBe('pullup');
    expect(flwOf('do pull-ups')?.variant).toBe('over');
    expect(flwOf('do chin-ups')?.variant).toBe('under');
    expect(flwOf('do underhand pull-ups')?.variant).toBe('under');
    expect(flwOf('do 5 pull ups')?.n).toBe(5);
    for (const p of ['jump on a trampoline', 'bounce on a trampoline', 'trampoline', 'jump on the trampoline at the trampoline park', 'trampolining in the garden', 'do a tuck jump on the trampoline'])
      expect(flwOf(p)?.kind, p).toBe('trampoline');
    expect(flwOf('do a tuck jump on the trampoline')?.variant).toBe('tuck');
    for (const p of ['do lunges', 'walking lunges', 'lunge exercise', 'do reverse lunges', 'do 8 lunges', 'forward lunges', 'do walking lunges across the room', 'lunges'])
      expect(flwOf(p)?.kind, p).toBe('lunge');
    expect(flwOf('walking lunges')?.variant).toBe('walk');
    expect(flwOf('do reverse lunges')?.variant).toBe('reverse');
    expect(flwOf('do lunges')?.variant).toBe('forward');
    expect(flwOf('do lunges with your arms at your sides')?.variant).toBe('forward:sides');
    expect(flwOf('do 8 lunges')?.n).toBe(8);
  });
  it('leaves look-alikes alone', () => {
    for (const p of ['pull up a chair', 'pull up the car', 'pull up your socks', 'pull up a website', 'pull up the map on your phone', 'pull up next to the curb', 'buy pull-ups diapers for the toddler',
      'a pull-up resistor', 'install a pull-up bar', 'keep your chin up', 'chin up, buddy',
      'the trampoline effect of a golf driver', 'do a backflip on a trampoline', 'fall off the trampoline', 'set up the trampoline', 'slam dunk off a trampoline', 'watch the kids on the trampoline',
      'lunge at someone', 'lunge for the ball', 'a fencing lunge', 'lunge forward and grab the rope', 'do side lunges', 'a jump lunge', 'a yoga low lunge stretch', 'lunge a horse', 'the goalkeeper lunges to save it',
      'run and do lunges', 'do pull-ups while walking'])
      expect(['pullup', 'trampoline', 'lunge'].includes(flwOf(p)?.kind ?? ''), p).toBe(false);
  });
  it('stage the whole clip; self-correct keeps every part; off = the old clip', () => {
    for (const [d, sw] of [[pull('do pull-ups on a bar'), PULLUP_STAGING], [tramp('jump on a trampoline'), TRAMPOLINE_STAGING], [lunge('do lunges'), LUNGE_STAGING]] as const) {
      expect(flwRunOf(d)?.beats.map((b) => b.beatIndex)).toEqual(d.beats.map((b) => b.beatIndex));
      for (const p of ['head', 'spine', 'left_arm', 'right_arm', 'legs'] as const) expect(flwPart(d, 0, p)).toBe(true);
      const was = sw.on;
      sw.on = false;
      try {
        expect(flwRunOf(d)).toBeUndefined();
        expect(flwOfClip(compileClip(d))).toBeUndefined();
      } finally { sw.on = was; }
    }
  });
});

describe('pull-ups', () => {
  it('jumps to the bar overhand, 4 reps with the chin over it, the hands staying on it, the ankles crossed, drops and lands', () => {
    const d = pull('do pull-ups on a bar');
    const c = compileClip(d);
    const f = flwOfClip(c)!;
    expect(f.kind).toBe('pullup');
    expect(seatsOf(c).map((s) => s.kind)).toContain('pullup_bar');
    expect(f.hang.length).toBe(1);
    expect(f.air?.length).toBe(2);
    expect(f.cel?.win.reps?.length).toBe(4);
    const m = workoutMetrics(c, d)!;
    expect(m.reps).toBe(4);
    expect(m.chinCm).toBeGreaterThan(0);
    expect(m.gripCm).toBeLessThan(4);
    expect(m.barGapCm).toBeGreaterThan(1);
    expect(m.ankles).toBe('crossed');
    expect(m.hangS).toBeGreaterThan(6);
    expect(m.landed).toBe(true);
    expect(m.durS).toBeLessThanOrEqual(13);
    judged(m);
  }, 120_000);
  it('chin-ups: underhand, three when asked', () => {
    const d = pull('do three chin-ups');
    const c = compileClip(d);
    expect(flwOfClip(c)?.cel?.val.grip).toBe('under');
    const m = workoutMetrics(c, d)!;
    expect(m.reps).toBe(3);
    expect(m.gripCm).toBeLessThan(6);
    judged(m);
  }, 120_000);
});

describe('the trampoline', () => {
  it('steps on, rebounds 6 times growing past 0.7 m with the arms swinging up, the bed dipping under the feet, settles and steps off', () => {
    const d = tramp('jump on a trampoline');
    const c = compileClip(d);
    const f = flwOfClip(c)!;
    expect(f.kind).toBe('trampoline');
    const seat = seatsOf(c).find((s) => s.kind === 'trampoline')!;
    expect(seat.flw?.dips?.length).toBeGreaterThan(50);
    const m = workoutMetrics(c, d)!;
    expect(m.bounces).toBe(6);
    const hs = m.heights.split(' ').map(Number);
    for (let i = 1; i < 5; i++) expect(hs[i]).toBeGreaterThan(hs[i - 1]);
    expect(m.topM).toBeGreaterThanOrEqual(0.7);
    expect(m.topM).toBeLessThanOrEqual(1);
    expect(m.dipCm).toBeGreaterThan(15);
    expect(m.armsUp).toBe(6);
    expect(m.onBedFrac).toBe(1);
    expect(m.offBed).toBe(true);
    expect(m.durS).toBeLessThanOrEqual(13.5);
    judged(m);
  }, 120_000);
  it('the bed: its top dips where the feet are and nowhere off it', () => {
    const c = compileClip(tramp('jump on a trampoline'));
    const seat = seatsOf(c).find((s) => s.kind === 'trampoline')!;
    const deepest = seat.flw!.dips!.reduce((a, b) => (b[3] > a[3] ? b : a));
    const [cx, cz, D] = dipAt(seat.flw!.dips, deepest[0]);
    expect(D).toBeCloseTo(deepest[3], 3);
    expect(bedTop(seat.flw!, cx, cz, deepest[0])).toBeCloseTo(seat.flw!.h! - D, 2);
    expect(bedTop(seat.flw!, 0, 0.95, deepest[0])).toBeUndefined();
  }, 120_000);
  it('a tuck jump when asked', () => {
    const d = tramp('do a tuck jump on the trampoline');
    const m = workoutMetrics(compileClip(d), d)!;
    expect(m.tuck).toBe(1);
    judged(m);
  }, 120_000);
});

describe('lunges', () => {
  it('6 alternating forward lunges: the back knee 5 cm off the floor, the front shin vertical, the trunk upright, back to standing each time', () => {
    const d = lunge('do lunges');
    const c = compileClip(d);
    expect(flwOfClip(c)?.kind).toBe('lunge');
    const m = workoutMetrics(c, d)!;
    expect(m.reps).toBe(6);
    expect(m.sides).toMatch(/^(lr){3}$|^(rl){3}$/);
    expect(m.kneeCm).toBeGreaterThanOrEqual(3);
    expect(m.kneeCm).toBeLessThanOrEqual(7);
    expect(m.shinDeg).toBeLessThan(8);
    expect(m.trunkDeg).toBeLessThan(10);
    expect(m.travelM).toBeLessThan(0.1);
    expect(m.standsUp).toBe(true);
    expect(m.durS).toBeLessThanOrEqual(13);
    judged(m);
  }, 120_000);
  it('walking lunges travel forward a stride a rep', () => {
    const d = lunge('walking lunges');
    const m = workoutMetrics(compileClip(d), d)!;
    expect(m.reps).toBe(6);
    expect(m.travelM).toBeGreaterThan(5);
    judged(m);
  }, 120_000);
  it('reverse lunges step back', () => {
    const d = lunge('do reverse lunges');
    const c = compileClip(d);
    expect(flwOfClip(c)?.cel?.val.mode).toBe('reverse');
    const m = workoutMetrics(c, d)!;
    expect(m.reps).toBe(6);
    expect(m.travelM).toBeLessThan(0.1);
    judged(m);
  }, 120_000);
});
