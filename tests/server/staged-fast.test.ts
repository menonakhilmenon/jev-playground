// The staged fast path (docs/staged-fast.md): a prompt a whole-clip staged module claims skips the LLM pipeline.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HumanoidService } from '../../src/server/humanoid';
import { HumanoidRulesProvider, RulesPlanner, ScriptWriter, type BeatEscalator, type BeatsDecision, type HumanoidDirector } from '../../src/humanoid/direct';
import { poseMeta } from '../../src/humanoid';
import { compileClipDetailed, stagedClaimOf } from '../../src/humanoid/compile';
import { stagedClaim, stagedFastOn } from '../../src/humanoid/staged-claim';
import type { LivelyProfile, PersonalityProfile } from '../../src/humanoid/types';

const POSES = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
const dir = mkdtempSync(join(tmpdir(), 'hsf-'));

interface Counts { script: number; cast: number; decide: number; character: number; escalate: number }
function mk(counts: Counts, opts: { character?: 'ok' | 'fail' | 'none'; tempo?: string } = {}) {
  const beat = (action: string) => ({
    action, intent: 'x', emotion: null, startS: 0, endS: 0.9, holdS: 0.6, lead: 'right_arm', dominantHand: 'right', anticipation: 'none', accent: 'soft',
    gaze: 'at the viewer', weightShift: 'none', secondary: 'none', returnToRest: true,
    body: { head: 'hold', spine: 'hold', left_arm: 'hold', right_arm: 'raise', legs: 'hold' },
  });
  const script = { character: { emotion: 'friendly', energy: 0.5, style: 'adult' }, beats: [beat('does it')] };
  const fetchFn = (async (_u: unknown, init?: { body?: string }) => {
    const castCall = JSON.parse(init?.body ?? '{}').text?.format?.name === 'animation_character';
    if (castCall) counts.cast++; else counts.script++;
    const out = castCall ? { character: { emotion: 'focused', energy: 0.7, style: 'adult, sporty', archetype: 'keen pool player', adjectives: ['steady', 'precise'] } } : script;
    return new Response(JSON.stringify({ model: 'gpt-6-luna', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(out) }] }], usage: { input_tokens: 300, output_tokens: 40 } }), { status: 200 });
  }) as typeof fetch;
  const decisions: HumanoidDirector & { decideCharacter?: unknown } = {
    name: 'decisions',
    async decide(p) {
      counts.decide++;
      const d = new HumanoidRulesProvider().decideSync(p, POSES);
      d.beats.forEach((b) => (b.confidence = 0.9));
      return { ...d, source: 'decisions_api', latencyMs: 300, costUsd: 0.0004 };
    },
  };
  if (opts.character !== 'none') {
    decisions.decideCharacter = async (plan: { seed?: number }) => {
      counts.character++;
      if (opts.character === 'fail') throw new Error('boom');
      const personality: PersonalityProfile = { archetype: '', adjectives: [], knobs: { energy: 'high', exaggeration: 'natural', tempo: 'neutral', posture: 'proud', symmetry: 'twinned', arcs: 'arced', settle: 'soft', gesture_size: 'medium', mannerism: 'none' }, probabilities: {}, source: 'decisions_api' } as unknown as PersonalityProfile;
      const lively: LivelyProfile = { seed: plan.seed ?? 0, stance: 'wide', intensity: 'subtle', headTilt: 'level', probabilities: {}, sampled: [] };
      return { personality, lively, ...(opts.tempo ? { tempo: opts.tempo } : {}), latencyMs: 350, costUsd: 0.0003, inputTokens: 1500, raw: { refusals: [] } };
    };
  }
  const llm: HumanoidDirector & BeatEscalator = {
    name: 'llm',
    async decideBeats(p, _poses, idx): Promise<BeatsDecision> {
      counts.escalate++;
      const d = new HumanoidRulesProvider().decideSync(p, POSES);
      return { beats: d.beats.filter((b) => idx.includes(b.beatIndex)).map((b) => ({ ...b, confidence: 0.95, probabilities: {} })), latencyMs: 1200, costUsd: 0.002, raw: {} };
    },
    async decide(p) {
      const r = await this.decideBeats(p, POSES, p.beats.map((b) => b.index));
      return { prompt: p.prompt, plan: p, beats: r.beats, source: 'llm_escalation', confidence: 0.95, latencyMs: r.latencyMs, costUsd: r.costUsd, raw: r.raw };
    },
  };
  return new HumanoidService({
    statePath: join(dir, `state-${Math.random()}.json`), benchPath: join(dir, 'none.json'), sheetDir: join(dir, 'sheets'), hasApiKey: () => true,
    offlineJudge: true, capturer: null, log: () => {}, anchor: null,
    llmPlanner: { name: 'llm', plan: async (p) => ({ ...new RulesPlanner().planSync(p), source: 'llm', latencyMs: 800 }) },
    scriptWriter: new ScriptWriter({ apiKey: 'k', fetch: fetchFn }),
    decisions, llm,
  });
}
const zero = (): Counts => ({ script: 0, cast: 0, decide: 0, character: 0, escalate: 0 });
const UI = { mode: 'decisions' as const, system2: true, planner: 'script' as const, scriptMode: 'fast' as const, selfCorrect: { rounds: 2, allowReference: false, allowScript: false }, realMotion: 'auto' as const, timeline: 'auto' as const };

afterEach(() => { delete process.env.HUMANOID_STAGED_FAST; });

describe('stagedClaim', () => {
  it('claims the prompts a whole-clip module stages, with the module the compile records', () => {
    const cases: [string, string][] = [['play pool', 'handtool'], ['walk like a zombie', 'handtool'], ['do pull-ups', 'floorwall'], ['shake hands', 'greet'], ['do the floss dance', 'mlb'], ['ride a horse', 'mount'], ['sneeze', 'react'], ['flip pancakes in a frying pan', 'handtool']];
    for (const [p, m] of cases) {
      const r = stagedClaim(p, 7);
      expect(r?.claim.module, p).toBe(m);
      // the compile of that same decision is staged by that module, whole clip
      const clip = compileClipDetailed({ ...r!.decision, lively: { seed: 7, stance: 'square', intensity: 'subtle', headTilt: 'level', probabilities: {}, sampled: [] } }).clip as unknown as Record<string, unknown[]>;
      const key = m === 'mount' || m === 'ride' ? 'board' : m;
      expect(clip[key]?.length, p).toBeGreaterThan(0);
    }
  });

  it('leaves generic prompts and look-alikes to the full pipeline', () => {
    for (const p of ['dance happily', 'act surprised then run away', 'stretch after waking up', 'celebrate winning a game', 'sneak across the room', 'act like a cat', 'tell a funny story with your hands', 'look around nervously and hide', 'wave hello, then take a bow', 'pancake day', 'paint your nails', 'a pool party', 'car pool', "don't panic", 'cry for help', 'nothing to sneeze at']) {
      expect(stagedClaim(p), p).toBeUndefined();
    }
  });

  it('is the function the compile uses: a robot run or a timeline decision is never claimed', () => {
    const r = stagedClaim('play pool')!;
    expect(stagedClaimOf({ ...r.decision, timeline: { tracks: [] } } as never)).toBeUndefined();
    expect(stagedClaim('do the robot')).toBeUndefined();
  });

  it('HUMANOID_STAGED_FAST=0 turns it off', () => {
    expect(stagedFastOn({})).toBe(true);
    expect(stagedFastOn({ HUMANOID_STAGED_FAST: '0' })).toBe(false);
  });
});

describe('HumanoidService staged fast path', () => {
  it('a claimed prompt skips the script writer, the decisions, escalation and self-correct: a cast call and a character call', async () => {
    const c = zero();
    const s = mk(c);
    const r = await s.run({ prompt: 'play pool', seed: 11, ...UI });
    expect(c).toEqual({ script: 0, cast: 1, decide: 0, character: 1, escalate: 0 });
    expect((r.decision.raw as { staged?: { character?: { archetype?: string } } }).staged?.character?.archetype).toBe('keen pool player');
    expect(r.selfCorrect).toBeUndefined();
    expect(r.tau).toBeUndefined();
    const raw = r.decision.raw as { staged?: { module: string; kind?: string; reason: string }; escalatedBeats: number[] };
    expect(raw.staged).toMatchObject({ module: 'handtool', kind: 'pool' });
    expect(raw.staged!.reason).toMatch(/staged fast path/);
    expect(raw.escalatedBeats).toEqual([]);
    expect(r.decision.lively?.seed).toBe(11);
    expect(r.decision.lively?.stance).toBe('wide');
    expect(r.decision.costUsd).toBeCloseTo(0.0003);
    expect((r.clip as unknown as { handtool: unknown[] }).handtool.length).toBe(1);
    await s.drain(); // the judge still runs
    expect(s.metrics().series.reward).toHaveLength(1);
    expect(s.learners.bandit.contexts()).toEqual([]); // no beat's picks were rendered: nothing learned per beat
  });

  it("the character call's pace sets the beats' tempo, which a staging reads", async () => {
    const r = await mk(zero(), { tempo: 'slow' }).run({ prompt: 'do push-ups', seed: 4, ...UI });
    expect(r.decision.beats.every((b) => b.tempo === 'slow')).toBe(true);
    const r2 = await mk(zero()).run({ prompt: 'do push-ups', seed: 4, ...UI });
    expect((r.clip as unknown as { gym: unknown[] }).gym.length).toBe(1);
    expect(r.clip.durationMs).toBeGreaterThan(r2.clip.durationMs); // a slow set takes longer
  });

  it('a failed character call falls back to the local picks; a director without it makes no call at all', async () => {
    for (const character of ['fail', 'none'] as const) {
      const c = zero();
      const s = mk(c, { character });
      const r = await s.run({ prompt: 'do pull-ups', seed: 3, ...UI });
      expect(c).toEqual({ script: 0, cast: 1, decide: 0, character: character === 'fail' ? 1 : 0, escalate: 0 });
      expect(r.decision.lively?.seed).toBe(3);
      expect(r.decision.personality).toBeDefined();
      expect((r.decision.raw as { staged?: { module: string } }).staged?.module).toBe('floorwall');
      await s.drain();
    }
  });

  it('an unclaimed prompt takes the full pipeline', async () => {
    const c = zero();
    const s = mk(c);
    const r = await s.run({ prompt: 'wave hello, then take a bow', seed: 5, ...UI });
    expect(c.script).toBeGreaterThanOrEqual(1);
    expect(c.decide).toBeGreaterThanOrEqual(1);
    expect(c.character).toBe(0);
    expect(c.cast).toBe(0);
    expect((r.decision.raw as { staged?: unknown }).staged).toBeUndefined();
    expect(r.decision.plan.script).toBeDefined();
    await s.drain();
  });

  it('HUMANOID_STAGED_FAST=0 (or stagedFast: false) restores the old path', async () => {
    process.env.HUMANOID_STAGED_FAST = '0';
    const c = zero();
    const s = mk(c);
    const r = await s.run({ prompt: 'play pool', seed: 11, ...UI });
    expect(c.script).toBeGreaterThanOrEqual(1);
    expect(c.decide).toBeGreaterThanOrEqual(1);
    expect(c.character).toBe(0);
    expect((r.decision.raw as { staged?: unknown }).staged).toBeUndefined();
    expect((r.clip as unknown as { handtool: unknown[] }).handtool.length).toBe(1); // still staged, by the compile
    delete process.env.HUMANOID_STAGED_FAST;
    const c2 = zero();
    const r2 = await mk(c2).run({ prompt: 'play pool', seed: 11, ...UI, stagedFast: false } as never);
    expect(c2.decide).toBeGreaterThanOrEqual(1);
    expect((r2.decision.raw as { staged?: unknown }).staged).toBeUndefined();
    await s.drain();
  });
});
