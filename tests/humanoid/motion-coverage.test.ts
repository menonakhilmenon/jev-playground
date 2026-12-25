// Motion coverage pass (docs/gen-bench.md "Motion coverage"): the generic writer's note, the half-turn read of a
// "spins around to flee" beat. (The escalation's 1-based keys are tested in direct.test.ts.)
import { describe, expect, it } from 'vitest';
import { SCRIPT_MOTION_NOTE, ScriptWriter } from '../../src/humanoid/direct/script.js';
import { spinBeatsOf } from '../../src/humanoid/spin.js';
import { walkArmsDecision } from '../../src/humanoid/compile.js';
import { makeDecision } from '../../src/humanoid/demo.js';
import type { RootMove, SequenceDecision } from '../../src/humanoid/types.js';
import { mockFetch, responsesBody } from './direct-fixtures.js';

const withEnv = async <T>(k: string, v: string | undefined, f: () => Promise<T> | T): Promise<T> => {
  const prev = process.env[k];
  if (v === undefined) delete process.env[k]; else process.env[k] = v;
  try { return await f(); } finally { if (prev === undefined) delete process.env[k]; else process.env[k] = prev; }
};

const body = { head: 'hold', spine: 'hold', left_arm: 'hold', right_arm: 'hold', legs: 'hold' };
const script = {
  character: { emotion: 'happy', energy: 0.6, style: 'adult', archetype: 'cheerful dancer', adjectives: ['bouncy'] },
  beats: [{ action: 'sways left', intent: 'fun', emotion: null, startS: 0, endS: 0.6, holdS: 0.3, body: { ...body, spine: 'sway the torso to the left' }, lead: 'chest', dominantHand: 'none', anticipation: 'none', accent: 'soft', gaze: 'at the viewer', weightShift: 'none', secondary: 'none', returnToRest: true }],
};
const developerOf = (f: ReturnType<typeof mockFetch>) => String((f.calls[0].input as { content: string }[])[0].content);

describe('script writer motion-coverage note', () => {
  it('is appended to the generic writer instructions by default', async () => {
    const f = mockFetch([{ body: responsesBody(script) }]);
    await new ScriptWriter({ apiKey: 'k', fetch: f.fn }).write('dance happily');
    expect(developerOf(f).endsWith(SCRIPT_MOTION_NOTE)).toBe(true);
    expect(SCRIPT_MOTION_NOTE).toMatch(/never one pose held/);
  });
  it('HUMANOID_SCRIPT_MOTION=0 restores the old instructions', async () => {
    const f = mockFetch([{ body: responsesBody(script) }]);
    await withEnv('HUMANOID_SCRIPT_MOTION', '0', () => new ScriptWriter({ apiKey: 'k', fetch: f.fn }).write('dance happily'));
    expect(developerOf(f)).not.toContain('MOTION COVERAGE');
  });
});

function dec(prompt: string, beats: { phrase: string; root?: RootMove; turnDeg?: number; legsText?: string }[]): SequenceDecision {
  const d = makeDecision(prompt, beats.map((b) => ({ phrase: b.phrase })));
  beats.forEach((b, i) => { d.beats[i] = { ...d.beats[i], root: b.root ?? 'stay', ...(b.turnDeg ? { turnDeg: b.turnDeg } : {}) }; });
  d.plan = { ...d.plan, script: { character: script.character, beats: beats.map((b) => ({ ...script.beats[0], action: b.phrase, body: { ...body, legs: b.legsText ?? 'hold' } })) } } as never;
  return d;
}

describe('spin detection: a half turn named with a spin word', () => {
  const flee = (turnDeg?: number, legsText?: string) => dec('act surprised then run away', [
    { phrase: 'jerks back in surprise' },
    { phrase: 'spins around to flee', root: 'turn_right', turnDeg, legsText },
    { phrase: 'runs away for about four steps', root: 'step_forward' },
  ]);
  it('a decided 180 (or a legs direction saying 180 / face away) is half a spin, not a full 360', () => {
    expect(spinBeatsOf(flee(180)).get(1)).toMatchObject({ role: 'spin', turnDeg: -180 });
    expect(spinBeatsOf(flee(undefined, 'turn 180 degrees on the spot')).get(1)).toMatchObject({ role: 'spin', turnDeg: -180 });
  });
  it('no half cue, a spin prompt, or HUMANOID_SPIN_HALF=0 keep the full turn', async () => {
    expect(spinBeatsOf(flee()).get(1)).toMatchObject({ role: 'spin', turnDeg: -360 });
    const spinPrompt = dec('spin around', [{ phrase: 'spins around', root: 'turn_left', turnDeg: 180 }]);
    expect(spinBeatsOf(spinPrompt).get(0)).toMatchObject({ role: 'spin', turnDeg: 360 });
    await withEnv('HUMANOID_SPIN_HALF', '0', () => expect(spinBeatsOf(flee(180)).get(1)).toMatchObject({ role: 'spin', turnDeg: -360 }));
  });
});

describe('walking arms (walkArmsDecision)', () => {
  const walk = () => {
    const d = makeDecision('run away', [{ phrase: 'runs away', root: 'step_forward', legs: 'step_left_forward', left_arm: 'point_forward', right_arm: 'swing_back' } as never, { phrase: 'points ahead', left_arm: 'point_forward' } as never]);
    d.beats[0].steps = 4;
    d.plan = { ...d.plan, script: { character: script.character, beats: [
      { ...script.beats[0], action: 'runs away', body: { ...body, left_arm: 'pump the arm forward and back with the run', right_arm: 'swing back', legs: 'run forward four steps' } },
      { ...script.beats[0], action: 'points ahead', body: { ...body, left_arm: 'point straight ahead' } },
    ] } } as never;
    return d;
  };
  it('a walking beat\'s swing / pump-with-the-steps arms rest so the gait swings them; other beats and gestures are kept', () => {
    const out = walkArmsDecision(walk());
    expect(out.beats[0].poses.left_arm).toBe('rest');
    expect(out.beats[0].poses.right_arm).toBe('rest');
    expect(out.beats[1].poses.left_arm).toBe('point_forward'); // not walking
    const pointing = walk();
    (pointing.plan.script!.beats[0].body as Record<string, string>).left_arm = 'point ahead at the door while walking';
    expect(walkArmsDecision(pointing).beats[0].poses.left_arm).toBe('point_forward');
  });
  it('HUMANOID_WALK_ARMS=0 returns the decision unchanged', async () => {
    const d = walk();
    await withEnv('HUMANOID_WALK_ARMS', '0', () => expect(walkArmsDecision(d)).toBe(d));
  });
});

describe('walking legs (walkArmsDecision)', () => {
  const run = (legsText: string, prevLegs = 'stand') => {
    const d = makeDecision('run away', [{ phrase: 'turns', legs: prevLegs } as never, { phrase: 'runs away', root: 'step_forward', legs: 'crouch' } as never]);
    d.beats[1].steps = 6;
    d.plan = { ...d.plan, script: { character: script.character, beats: [{ ...script.beats[0], body: { ...body } }, { ...script.beats[0], action: 'runs away', body: { ...body, legs: legsText } }] } } as never;
    return d;
  };
  it('a 6-step run picked as a crouch walks; a crouched walk or one from a crouch keeps its legs', async () => {
    expect(walkArmsDecision(run('run forward about six quick steps')).beats[1].poses.legs).toBe('step_left_forward');
    expect(walkArmsDecision(run('creep forward six steps in a low crouch')).beats[1].poses.legs).toBe('crouch');
    expect(walkArmsDecision(run('take six careful steps forward', 'crouch')).beats[1].poses.legs).toBe('crouch');
    await withEnv('HUMANOID_WALK_LEGS', '0', () => expect(walkArmsDecision(run('run forward about six quick steps')).beats[1].poses.legs).toBe('crouch'));
  });
});
