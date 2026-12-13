// Realism v2 (improvement #10): v2 features, take decoding, group keys and out-of-fold scoring. No network.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { HumanoidClip } from '../../src/humanoid/types.js';
import type { ClipTrack } from '../../src/humanoid/motionlib/types.js';
import { compileClip } from '../../src/humanoid/compile.js';
import { DEMO_DECISIONS } from '../../src/humanoid/demo.js';
import { freezeClip, keyframeClip, mulberry32 } from '../../src/humanoid/realism/augment.js';
import { computeFeaturesV2, FEATURE_NAMES_V2, V2_ONLY_NAMES } from '../../src/humanoid/realism/features-v2.js';
import { denseFramesV2, judgeRealismV2, loadRealismV2, realismGroupKey, trackToClip } from '../../src/humanoid/realism/v2.js';
import { loadPosePool } from '../../src/humanoid/realism/index.js';

const TRACKS = JSON.parse(gunzipSync(readFileSync('data/motionlib/tracks.json.gz')).toString('utf8')) as Record<string, ClipTrack>;
const REAL = trackToClip(TRACKS.bandai_bye_happy);
const GEN: HumanoidClip = compileClip(DEMO_DECISIONS['wave-then-sit']);

describe('realism v2 features', () => {
  it('decodes a motionlib take into a 30 fps clip', () => {
    expect(REAL.keys.length).toBe(TRACKS.bandai_bye_happy.frames.length);
    expect(REAL.keys[1].tMs).toBe(33);
    expect(REAL.durationMs).toBeGreaterThan(2000);
  });

  for (const [name, clip] of [['real take', REAL], ['compiled demo', GEN]] as const) {
    it(`are finite and deterministic on a ${name}`, () => {
      const pool = loadPosePool();
      const fr = denseFramesV2(clip).slice(0, 90);
      const a = computeFeaturesV2(fr, { pool });
      const b = computeFeaturesV2(structuredClone(fr), { pool });
      expect(a.values).toEqual(b.values);
      expect(Object.keys(a.values)).toEqual(FEATURE_NAMES_V2);
      for (const f of FEATURE_NAMES_V2) expect(Number.isFinite(a.values[f]), f).toBe(true);
    });
  }

  it('rotation features fall back to -1 without local rotations', () => {
    const fr = denseFramesV2(REAL).slice(0, 90).map(({ joints: _j, ...s }) => s);
    const v = computeFeaturesV2(fr).values;
    expect(v.wrist_active_frac).toBe(-1);
    expect(v.gaze_shifts_per_s).toBe(-1);
    expect(V2_ONLY_NAMES.length).toBeGreaterThan(20);
  });
});

describe('realism v2 group keys', () => {
  it('normalizes', () => {
    expect(realismGroupKey({ kind: 'real', performer: 'cmu-143' })).toBe('perf:cmu-143');
    expect(realismGroupKey({ kind: 'gen', prompt: '  Waves   Goodbye\n happily ' })).toBe('prompt:waves goodbye happily');
  });
});

describe('realism v2 judge', () => {
  const file = loadRealismV2();
  it('scores a real take above its frozen and keyframed versions', () => {
    const rng = mulberry32(3);
    const real = judgeRealismV2(REAL);
    const frozen = judgeRealismV2(freezeClip(REAL, rng).clip);
    const keyed = judgeRealismV2(keyframeClip(REAL, rng));
    expect(real.score).toBeGreaterThan(frozen.score);
    expect(real.score).toBeGreaterThan(keyed.score);
    expect(real.score).toBeGreaterThan(judgeRealismV2(GEN).score);
    expect(real.top.length).toBeGreaterThan(0);
    expect(real.windows.length).toBeGreaterThan(0);
  });

  it('groupKey selects the out-of-fold model; unknown groups use the full model', () => {
    const [g, fold] = Object.entries(file.groupFold)[0];
    const r = judgeRealismV2(REAL, undefined, { groupKey: g });
    expect(r.fold).toBe(fold);
    expect(file.folds.length).toBe(file.cv.k);
    const u = judgeRealismV2(REAL, undefined, { groupKey: 'prompt:never seen before xyz' });
    expect(u.fold).toBeUndefined();
    expect(u.score).toBeCloseTo(judgeRealismV2(REAL).score, 10);
  });
});
