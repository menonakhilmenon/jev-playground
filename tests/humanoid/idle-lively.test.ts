// Lively idle opt-in (docs/pipeline.md): request idle 'lively' -> decision.idle = IDLE_LIVELY -> the compiled clip's idle
// layer runs at x1.5; absent = the default strength, and CompileOptions.idle still overrides the decision.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compileClipDetailed } from '../../src/humanoid/compile.js';
import type { LaggedClip } from '../../src/humanoid/sample.js';
import { IDLE_LIVELY, IDLE_STRENGTH, parseIdleRequest } from '../../src/humanoid/idle.js';
import type { SequenceDecision } from '../../src/humanoid/types.js';

const SCRIPT = JSON.parse(readFileSync('data/quality/decisions-script.json', 'utf8')).entries as Record<string, { decision: SequenceDecision }>;
const wave = () => structuredClone(SCRIPT['bandai_wave-right-hand_normal'].decision);
const strength = (d: SequenceDecision, o = {}) => (compileClipDetailed(d, o).clip as LaggedClip).idle?.strength;

describe('lively idle', () => {
  it('parses the request field', () => {
    expect(parseIdleRequest('lively')).toBe(IDLE_LIVELY);
    expect(parseIdleRequest('normal')).toBeUndefined();
    expect(parseIdleRequest(2)).toBeUndefined();
    expect(parseIdleRequest(undefined)).toBeUndefined();
  });

  it('decision.idle sets the idle strength; absent keeps the default; CompileOptions.idle overrides', () => {
    const d = wave();
    expect(strength(d)).toBe(IDLE_STRENGTH);
    const lively = { ...d, idle: IDLE_LIVELY };
    expect(strength(lively)).toBe(IDLE_LIVELY);
    expect(compileClipDetailed(lively).clip.id).not.toBe(compileClipDetailed(d).clip.id);
    expect(strength(lively, { idle: 1 })).toBe(1);
  });
});
