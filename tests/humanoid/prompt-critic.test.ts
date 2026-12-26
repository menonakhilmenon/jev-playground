// Prompt critic (src/humanoid/direct/prompt-critic.ts, docs/gen-bench.md "Prompt critic"): critique -> script edits ->
// re-decided beats -> keep / reject, on mocked vision, reviser and restage clients.
import { describe, expect, it } from 'vitest';
import { compileClip } from '../../src/humanoid/index.js';
import { DEFAULT_POSE } from '../../src/humanoid/poses.js';
import { sampleClip } from '../../src/humanoid/sample.js';
import { fk } from '../../src/humanoid/skeleton.js';
import { normalizeScript, scriptToPlan } from '../../src/humanoid/direct/index.js';
import { mergeRevision, type ReviseScriptInput, type ReviseScriptResult, type ScriptReviser } from '../../src/humanoid/direct/revise.js';
import {
  CHECK_SYSTEM, CRITIC_SYSTEM, PromptCritic, combineCheck, critiqueFeedback, parseCritique, type PromptCriticDeps,
} from '../../src/humanoid/direct/prompt-critic.js';
import { promptCriticOn } from '../../src/humanoid/direct/prompt-critic-switch.js';
import { parsePromptCritic } from '../../src/server/humanoid-logic.js';
import { HUMANOID_PREDICATES } from '../../src/humanoid/judge/tier2.js';
import type { VisionCall, VisionResult } from '../../src/judge/tier3.js';
import type { BeatDecision, BeatPlan, BeatScript, BodyPart, HumanoidClip, SequenceDecision } from '../../src/humanoid/types.js';

const HOLD = { head: 'hold', spine: 'hold', left_arm: 'hold', right_arm: 'hold', legs: 'hold' };
const beatRaw = (o: Omit<Partial<BeatScript>, 'body'> & { body?: Partial<BeatScript['body']> }) => ({
  action: 'stands', intent: 'test', emotion: null, startS: 0, endS: 1, holdS: 0.6, lead: 'head', dominantHand: 'none', anticipation: 'none', accent: 'soft',
  gaze: 'at the viewer', weightShift: 'none', secondary: 'none', returnToRest: false, ...o, body: { ...HOLD, ...(o.body ?? {}) },
});
const PROMPT = 'cheer with the right arm up';
const SCRIPT = normalizeScript({
  character: { emotion: 'happy', energy: 0.6, style: 'adult' },
  beats: [
    beatRaw({ action: 'puts the left hand on the hip', startS: 0, endS: 0.8, holdS: 0.5, body: { left_arm: 'put the left hand on the hip' } }),
    beatRaw({ action: 'points ahead', startS: 1.3, endS: 2.2, holdS: 0.8, body: { right_arm: 'point straight ahead' } }),
  ],
}, PROMPT);
const beatD = (i: number, poses: Partial<Record<BodyPart, string>>): BeatDecision => ({ beatIndex: i, poses: { ...DEFAULT_POSE, ...poses }, root: 'stay', tempo: 'normal', easing: 'ease_in_out', hold: 'short', confidence: 0.9, probabilities: {} });
const decisionOf = (plan: BeatPlan, beats: BeatDecision[]): SequenceDecision => ({ prompt: PROMPT, plan, beats, source: 'decisions_api', confidence: 0.9, latencyMs: 0 });
const base = () => decisionOf(scriptToPlan(SCRIPT, PROMPT, { latencyMs: 0, costUsd: 0 }), [beatD(0, { left_arm: 'hand_on_hip' }), beatD(1, { right_arm: 'point_forward' })]);

/** "Images" encode whether the right hand is ever above the head (the fake critic / check read them). */
const armUp = (clip: HumanoidClip, times?: number[]) => (times ?? Array.from({ length: 20 }, (_, i) => (i / 19) * clip.durationMs)).some((t) => {
  const s = sampleClip(clip, t);
  const w = fk(s.joints, s.root);
  return w.r_wrist[1] > w.head[1] + 0.05;
});
const img = (up: boolean) => Buffer.from(JSON.stringify({ up }));
const read = (b: Buffer) => (JSON.parse(b.toString()) as { up: boolean }).up;

interface Fake { calls: { schema: string; model?: string }[]; revised: ReviseScriptInput[]; restaged: number }
function deps(o: { restagePose: string; forceEdit?: boolean; criticFails?: boolean }): { deps: PromptCriticDeps; fake: Fake } {
  const fake: Fake = { calls: [], revised: [], restaged: 0 };
  const vision = async (call: VisionCall, opts: { model?: string }): Promise<VisionResult> => {
    fake.calls.push({ schema: call.schemaName, model: opts.model });
    if (call.schemaName === 'prompt_critique') {
      if (o.criticFails) throw new Error('boom');
      const up = read(call.images[0]);
      const json = up && !o.forceEdit
        ? { viewer_read: 'cheering', scores: { action: 5, feeling: 4, character: 3, complete: 5, alive: 4 }, missing: [], beats: [], ok: true, edits: [] }
        : { viewer_read: 'pointing', scores: { action: 2, feeling: 3, character: 3, complete: 2, alive: 3 }, missing: ['the arm up'], beats: [{ beat: 1, verdict: 'wrong', note: 'points instead of cheering' }], ok: false,
          edits: [{ op: 'edit', beat: 1, change: 'raise the right arm straight overhead' }, { op: 'edit', beat: 7, change: 'no such beat' }] };
      return { json, model: opts.model ?? 'm', latencyMs: 1, inputTokens: 1000, outputTokens: 200 };
    }
    // check: image 1 vs image 2
    const a = read(call.images[0]), b = read(call.images[1]);
    return { json: { reason: 'x', better: a === b ? 'tie' : a ? '1' : '2' }, model: opts.model ?? 'm', latencyMs: 1, inputTokens: 500, outputTokens: 50 };
  };
  const reviser = {
    revise: async (input: ReviseScriptInput): Promise<ReviseScriptResult> => {
      fake.revised.push(input);
      const script = input.plan.script!;
      const merged = mergeRevision(script, {
        beats: [{ op: 'keep', from: 1, beat: null }, { op: 'edit', from: 2, beat: { ...script.beats[1], action: 'raises the right arm overhead', body: { ...script.beats[1].body, right_arm: 'raise the right arm straight overhead' } } }],
      }, PROMPT);
      return { ...merged, explanation: 'raised the arm', stats: { latencyMs: 1, costUsd: 0.001 }, plan: scriptToPlan(merged.script, PROMPT, { latencyMs: 1, costUsd: 0.001 }) };
    },
  } as unknown as ScriptReviser;
  return {
    fake,
    deps: {
      vision,
      sheet: async (clip) => img(armUp(clip)),
      frames: async (clip, times) => times.map((t) => img(armUp(clip, [t]))),
      reviser,
      restage: async (plan) => { fake.restaged++; return { ...decisionOf(plan, plan.beats.map((b) => beatD(b.index, b.index === 1 ? { right_arm: o.restagePose } : {}))), costUsd: 0.002 }; },
      compile: (d) => compileClip(d),
    },
  };
}

describe('prompt critic: critique -> edits -> keep / reject', () => {
  it('keeps a revision the check prefers in both orders; the untouched beat keeps its decision', async () => {
    const { deps: dp, fake } = deps({ restagePose: 'raise_overhead' });
    const input = base();
    const r = await new PromptCritic(dp).run(input, { model: 'critic-x', checkModel: 'check-y' });
    expect(r.report.kept).toBe(true);
    expect(r.report.rounds[0].outcome).toBe('kept');
    expect(r.report.rounds[0].check?.orders).toEqual(['new', 'new']);
    expect(r.report.rounds[0].changedBeats).toEqual([1]);
    // the reviser was told about beat 2 (1-based) only; the out-of-range edit was dropped
    expect(fake.revised[0].targetBeats).toEqual([1]);
    expect(fake.revised[0].feedback).toMatch(/beat 2: raise the right arm straight overhead/);
    expect(fake.revised[0].feedback).not.toMatch(/beat 8|no such beat/);
    expect(r.decision.beats[0]).toEqual(input.beats[0]);
    expect(r.decision.beats[1].poses.right_arm).toBe('raise_overhead');
    expect(armUp(r.clip)).toBe(true);
    // the critique and the check use their own models
    expect(fake.calls.filter((c) => c.schema === 'prompt_critique').map((c) => c.model)).toEqual(['critic-x']);
    expect(fake.calls.filter((c) => c.schema === 'recognise_pair').map((c) => c.model)).toEqual(['check-y', 'check-y']);
    expect(r.report.costUsd).toBeGreaterThan(0);
  });

  it('rejects a revision the check does not prefer and returns the input', async () => {
    const { deps: dp } = deps({ restagePose: 'arm_out_side' });
    const input = base();
    const r = await new PromptCritic(dp).run(input, {});
    expect(r.report.kept).toBe(false);
    expect(r.report.rounds[0].outcome).toBe('rejected_check');
    expect(r.report.rounds[0].check?.verdict).toBe('tie');
    expect(r.decision).toBe(input);
  });

  it('rejects when the check prefers the old clip', async () => {
    const { deps: dp } = deps({ restagePose: 'point_forward', forceEdit: true });
    const input = { ...base(), beats: [beatD(0, {}), beatD(1, { right_arm: 'raise_overhead' })] };
    const r = await new PromptCritic(dp).run(input, {});
    // restaged with point_forward: the arm comes down, the check sees the old one as the cheer
    expect(r.report.rounds[0].check?.orders).toEqual(['old', 'old']);
    expect(r.report.rounds[0].outcome).toBe('rejected_check');
    expect(r.decision).toBe(input);
  });

  it('a clip the critic calls ok is left alone (no reviser, no restage, no check)', async () => {
    const { deps: dp, fake } = deps({ restagePose: 'raise_overhead' });
    const input = { ...base(), beats: [beatD(0, {}), beatD(1, { right_arm: 'raise_overhead' })] };
    const r = await new PromptCritic(dp).run(input, { rounds: 2 });
    expect(r.report.rounds).toHaveLength(1);
    expect(r.report.rounds[0].outcome).toBe('ok');
    expect(fake.revised).toHaveLength(0);
    expect(fake.restaged).toBe(0);
    expect(fake.calls.map((c) => c.schema)).toEqual(['prompt_critique']);
    expect(r.decision).toBe(input);
  });

  it('two rounds: the second critiques the kept version and stops when it is ok', async () => {
    const { deps: dp, fake } = deps({ restagePose: 'raise_overhead' });
    const r = await new PromptCritic(dp).run(base(), { rounds: 2 });
    expect(r.report.rounds.map((x) => x.outcome)).toEqual(['kept', 'ok']);
    expect(fake.calls.filter((c) => c.schema === 'prompt_critique')).toHaveLength(2);
  });

  it('the realism guard rejects before the check is asked', async () => {
    const { deps: dp, fake } = deps({ restagePose: 'raise_overhead' });
    const input = base();
    // a guard no candidate can pass (it would have to gain a full point of realism)
    const r = await new PromptCritic(dp).run(input, { realismGuard: -1 });
    expect(r.report.rounds[0].outcome).toBe('rejected_realism');
    expect(fake.calls.map((c) => c.schema)).toEqual(['prompt_critique']);
    expect(r.decision).toBe(input);
  });

  it('an API failure (after the retries) leaves the clip as it was', async () => {
    const { deps: dp, fake } = deps({ restagePose: 'raise_overhead', criticFails: true });
    const input = base();
    const r = await new PromptCritic(dp).run(input, {});
    expect(r.report.rounds[0].outcome).toBe('error');
    expect(fake.calls.filter((c) => c.schema === 'prompt_critique')).toHaveLength(3);
    expect(r.decision).toBe(input);
  });
});

describe('prompt critic: pure pieces', () => {
  it('parseCritique clamps scores, drops bad edits and never removes every beat', () => {
    const c = parseCritique({ viewer_read: 'r', scores: { action: 9, feeling: 0 }, missing: ['a'], beats: [{ beat: 5, verdict: 'good', note: '' }], ok: true,
      edits: [{ op: 'remove', beat: 0, change: 'dull' }, { op: 'remove', beat: 1, change: 'dull' }, { op: 'swap', beat: 0, change: 'x' }, { op: 'add_after', beat: -1, change: 'start with a look' }] }, 2);
    expect(c.scores.action).toBe(5);
    expect(c.scores.feeling).toBe(1);
    expect(c.scores.alive).toBe(3);
    expect(c.beats).toEqual([]);
    expect(c.edits).toEqual([{ op: 'add_after', beat: -1, change: 'start with a look' }]);
    expect(c.ok).toBe(false); // edits remain
  });
  it('critiqueFeedback numbers beats from 1 and names the targets', () => {
    const f = critiqueFeedback({ viewerRead: 'v', scores: { action: 2, feeling: 2, character: 3, complete: 2, alive: 3 }, missing: ['m'], beats: [], ok: false,
      edits: [{ op: 'edit', beat: 2, change: 'bigger' }, { op: 'add_after', beat: 0, change: 'a look' }, { op: 'remove', beat: 3, change: 'empty' }] });
    expect(f.feedback).toMatch(/- beat 3: bigger/);
    expect(f.feedback).toMatch(/right after beat 1: a look/);
    expect(f.feedback).toMatch(/remove beat 4/);
    expect(f.targetBeats).toEqual([0, 2, 3]);
  });
  it('combineCheck: new wins only when it wins both orders', () => {
    expect(combineCheck(['new', 'new'])).toBe('new');
    expect(combineCheck(['new', 'tie'])).toBe('tie');
    expect(combineCheck(['old', 'old'])).toBe('old');
    expect(combineCheck(['new', 'old'])).toBe('tie');
    expect(combineCheck(['tie', 'tie'])).toBe('tie');
    expect(combineCheck(['old', 'tie'])).toBe('tie');
  });
  it('the critique and check wording is not the judge\'s matches_prompt question', () => {
    const judgeQ = HUMANOID_PREDICATES.find((p) => p.name === 'matches_prompt')!.instructions({ prompt: PROMPT, beats: [] });
    expect(CRITIC_SYSTEM).not.toContain('clearly performs the requested action');
    expect(CHECK_SYSTEM).not.toContain('clearly performs the requested action');
    expect(judgeQ).toContain('clearly performs the requested action');
  });
  it('the switch and the request field', () => {
    expect(promptCriticOn({ HUMANOID_PROMPT_CRITIC: '0' })).toBe(false);
    expect(promptCriticOn({ HUMANOID_PROMPT_CRITIC: '1' })).toBe(true);
    expect(parsePromptCritic(false, { HUMANOID_PROMPT_CRITIC: '1' })).toBeUndefined();
    expect(parsePromptCritic(undefined, { HUMANOID_PROMPT_CRITIC: '1' })).toEqual({ rounds: 1 });
    expect(parsePromptCritic(undefined, { HUMANOID_PROMPT_CRITIC: '0' })).toBeUndefined();
    expect(parsePromptCritic({ rounds: 5, model: 'gpt-6-luna', checkModel: 'bad model!' }, {})).toEqual({ rounds: 2, model: 'gpt-6-luna' });
  });
});
