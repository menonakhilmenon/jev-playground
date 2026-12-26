// Real-motion retrieval (docs/motionlib.md): track encoding, segmentation, retrieval + leakage exclusion, segment
// adaptation, the pose path staying byte-identical without segments, Tier 1 safety of segment clips (hard fails 0,
// guard), and the Decisions-answer mapping rules.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compileClip, compileClipDetailed, sampleClip, sampleTrace } from '../../src/humanoid/index.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../../src/humanoid/judge/index.js';
import { restJoints } from '../../src/humanoid/skeleton.js';
import { JOINTS, type BeatDecision, type SequenceDecision } from '../../src/humanoid/types.js';
import type { DecisionAnswer } from '../../src/decide/client.js';
import { atomicCuts, decodeFrame, encodeFrame, reversals } from '../../src/humanoid/motionlib/track.js';
import { leakageExclusion, loadMotionLibrary } from '../../src/humanoid/motionlib/library.js';
import { beatQuery, shortlist, travels, type ScoredSegment } from '../../src/humanoid/motionlib/retrieve.js';
import { adaptSegment, mirrorJoints } from '../../src/humanoid/motionlib/adapt.js';
import { candidateValue, mapSegments, motionKindName, segAmpName, segMirrorName, segPartsName, segQuestionName, segmentQuestions, segSpeedName, SEG_NONE } from '../../src/humanoid/motionlib/questions.js';
import { MOTION_KINDS, MOTION_KINDS_AUTO, segmentCategory } from '../../src/humanoid/motionlib/types.js';
import { parseRealMotion, parseTimeline } from '../../src/server/humanoid.js';
import { guardSegments } from '../../src/humanoid/motionlib/guard.js';
import type { SegmentChoice, SegmentMeta } from '../../src/humanoid/motionlib/types.js';
import { styleWeights } from '../../src/humanoid/style100/style.js';

const lib = loadMotionLibrary()!;
const load = (f: string) => JSON.parse(readFileSync(f, 'utf8')).entries as Record<string, { prompt: string; decision: SequenceDecision }>;
const hardFails = (d: SequenceDecision, noSegments = false) => {
  const c = compileClipDetailed(d, { noSegments }).clip;
  return runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), d).filter((x) => !x.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name));
};
const choiceOf = (seg: SegmentMeta, over: Partial<SegmentChoice> = {}): SegmentChoice => ({
  id: seg.id, clip: seg.clip, label: seg.label, style: seg.style, description: seg.description, source: seg.source, license: seg.license,
  p: 1, speed: 1, mirror: false, parts: 'whole_body', amplitude: 1, fps: lib.fps, frames: lib.frames(seg), ...over,
});
const withSeg = (d: SequenceDecision, beat: number, c: SegmentChoice): SequenceDecision => ({ ...d, beats: d.beats.map((b) => (b.beatIndex === beat ? { ...b, segment: c } : b)) });

describe('motionlib: library', () => {
  it('is built: a few hundred labelled segments with sources and licences', () => {
    expect(lib).toBeTruthy();
    expect(lib.segments.length).toBeGreaterThan(300);
    for (const s of lib.segments) {
      expect(s.durationMs).toBeGreaterThanOrEqual(450);
      expect(s.license).toMatch(/CC BY-NC|CMU/);
      expect(lib.frames(s).length).toBe(s.endFrame - s.startFrame + 1);
    }
    const labels = new Set(lib.segments.map((s) => s.label));
    for (const l of ['walk', 'idle', 'bow', 'bye', 'shrug', 'sit', 'jump']) expect(labels.has(l), l).toBe(true);
  });

  it('frame encoding round-trips to 0.1 deg / 1 mm', () => {
    const f = { joints: restJoints(), root: { x: 0.12345, y: 0.9876, z: -1.5, yaw: 33.33 } };
    f.joints.l_elbow = [-73.27, 1.04, -2.66];
    const g = decodeFrame(encodeFrame(f));
    for (const j of JOINTS) for (let a = 0; a < 3; a++) expect(Math.abs(g.joints[j][a] - f.joints[j][a])).toBeLessThanOrEqual(0.05 + 1e-9);
    expect(Math.abs(g.root.x - f.root.x)).toBeLessThanOrEqual(0.0005 + 1e-9);
    expect(Math.abs(g.root.yaw - f.root.yaw)).toBeLessThanOrEqual(0.05 + 1e-9);
  });

  it('atomic cuts: 0.5-3 s pieces at activity minima, covering the clip', () => {
    const fps = 30;
    const act = Array.from({ length: 300 }, (_, k) => 1 + Math.sin((2 * Math.PI * k) / 50));
    const cuts = atomicCuts(act, fps);
    expect(cuts.length).toBeGreaterThan(2);
    for (const [a, b] of cuts) { expect((b - a) / fps).toBeGreaterThanOrEqual(0.5 - 1e-9); expect((b - a) / fps).toBeLessThanOrEqual(3 + 1e-9); }
    for (let i = 1; i < cuts.length; i++) expect(cuts[i][0]).toBe(cuts[i - 1][1]);
  });

  it('reversals counts swings with hysteresis', () => {
    expect(reversals([0, 1, 0, 1, 0, 1], 0.5)).toBe(4);
    expect(reversals([0, 0.1, 0, 0.1, 0], 0.5)).toBe(0);
  });
});

describe('motionlib: retrieval', () => {
  const plan = load('data/quality/decisions-lively.json').bandai_bye_normal.decision.plan;
  const bs = plan.script!.beats[0];
  const q = beatQuery(bs, plan.beats[0].phrase, plan.script!.character, 'stay', bs.dominantHand, plan.prompt);

  it('a wave beat shortlists wave / goodbye recordings, diverse across clips, none travelling', () => {
    const s = shortlist(q, lib.segments);
    expect(s.length).toBeGreaterThanOrEqual(5);
    expect(s.length).toBeLessThanOrEqual(8);
    expect(s.filter((x) => /wave|bye/.test(x.seg.label)).length).toBeGreaterThanOrEqual(4);
    for (const x of s) expect(travels(x.seg)).toBe(false);
    const per = new Map<string, number>();
    for (const x of s) per.set(x.seg.clip, (per.get(x.seg.clip) ?? 0) + 1);
    expect(Math.max(...per.values())).toBeLessThanOrEqual(2);
  });

  it('leakage exclusion: take drops the reference clip, performer_action also the same performer doing the same action', () => {
    const take = leakageExclusion('bandai_bye_normal', 'take', lib.index);
    const pa = leakageExclusion('bandai_bye_normal', 'performer_action', lib.index);
    const s1 = shortlist(q, lib.segments, { exclude: take, k: 50 });
    const s2 = shortlist(q, lib.segments, { exclude: pa, k: 50 });
    expect(s1.some((x) => x.seg.clip === 'bandai_bye_normal')).toBe(false);
    expect(s1.some((x) => x.seg.clip.startsWith('bandai_bye_'))).toBe(true);
    const ref = lib.index.clips.find((c) => c.id === 'bandai_bye_normal')!;
    for (const x of s2) {
      const c = lib.index.clips.find((k) => k.id === x.seg.clip)!;
      expect(c.performer === ref.performer && c.id.split('_')[1] === 'bye').toBe(false);
    }
  });
});

describe('motionlib: adaptation', () => {
  const seg = lib.segments.find((s) => s.label === 'wave-right-hand' && s.kind === 'atomic')!;
  const rest = restJoints();
  it('mirror is an involution and swaps sides', () => {
    const f = decodeFrame(lib.frames(seg)[20]).joints;
    const m = mirrorJoints(f);
    expect(m.l_shoulder[0]).toBeCloseTo(f.r_shoulder[0], 6);
    expect(m.l_shoulder[1]).toBeCloseTo(-f.r_shoulder[1], 6);
    const mm = mirrorJoints(m);
    for (const j of JOINTS) for (let a = 0; a < 3; a++) expect(mm[j][a]).toBeCloseTo(f[j][a], 6);
  });
  it('speed rescales the duration; the root starts at the origin', () => {
    const a = adaptSegment(choiceOf(seg), rest);
    const b = adaptSegment(choiceOf(seg, { speed: 1.25 }), rest);
    expect(Math.abs(b.durationMs - a.durationMs / 1.25)).toBeLessThan(40);
    expect(a.frames[0].dx).toBe(0);
    expect(a.frames[0].dz).toBe(0);
  });
  it('a long incomplete segment is trimmed for a short beat; a complete gesture is not', () => {
    const long = lib.segments.find((s) => s.durationMs > 2800 && s.label === 'walk')!;
    expect(adaptSegment(choiceOf(long), rest, 1000).durationMs).toBeLessThan(long.durationMs - 300);
    const bow = lib.byId.get('cmu_113_02_bow@0-132')!;
    expect(adaptSegment(choiceOf(bow), rest, 1000).durationMs).toBeGreaterThan(bow.durationMs - 40);
  });
});

describe('motionlib: the pose path is unchanged', { timeout: 30000 }, () => {
  it('decisions without segments compile byte-identically with or without noSegments (golden hash of the lively set)', () => {
    const golden = JSON.parse(readFileSync('tests/humanoid/motionlib-golden.json', 'utf8')) as Record<string, string>;
    for (const [id, e] of Object.entries(load('data/quality/decisions-lively.json'))) {
      expect(compileClipDetailed(e.decision, { noSegments: true }).clip).toEqual(compileClip(e.decision));
      // golden = the engine before style100 idle became the default (gaitStyle false); prompts with no style word are unchanged by it
      const c = compileClip({ ...e.decision, gaitStyle: false });
      if (!Object.keys(styleWeights(e.decision.prompt)).length) expect(compileClip(e.decision), id).toEqual(c);
      // (a staged chair sit, chair.ts, plays its solved keys raw: a real window, no mocap)
      if (!c.seats) expect(c.real).toBeUndefined();
      const samples = [0, 0.13, 0.5, 0.77, 1].map((u) => sampleClip(c, c.durationMs * u));
      const h = createHash('sha1').update(JSON.stringify(c) + JSON.stringify(samples)).digest('hex').slice(0, 16);
      expect(h, id).toBe(golden[id]);
    }
  });
  it('noSegments equals compiling the decision with its segments stripped', () => {
    for (const e of Object.values(load('data/quality/decisions-motionlib.json'))) {
      if (!e.decision.beats.some((b) => b.segment)) continue;
      const stripped = { ...e.decision, beats: e.decision.beats.map(({ segment: _s, ...b }) => b as BeatDecision) };
      expect(compileClipDetailed(e.decision, { noSegments: true }).clip).toEqual(compileClip(stripped));
    }
  });
});

describe('motionlib: Tier 1 safety', () => {
  it('recorded real-motion decisions (whole-body and partial segments) have no hard fails', () => {
    let whole = 0, partial = 0;
    for (const f of ['data/quality/decisions-motionlib.json', 'data/quality/decisions-motionlib-performer_action.json']) {
      for (const [id, e] of Object.entries(load(f))) {
        for (const b of e.decision.beats) if (b.segment) b.segment.parts === 'whole_body' ? whole++ : partial++;
        expect(hardFails(e.decision).map((x) => x.name), `${f}:${id}`).toEqual([]);
        const c = compileClip(e.decision);
        if (e.decision.beats.some((b) => b.segment)) expect(c.real?.length).toBeGreaterThan(0);
      }
    }
    expect(whole).toBeGreaterThan(2);
    expect(partial).toBeGreaterThan(0);
  }, 30000); // heavy (full trace per clip): also over 5 s under a loaded full run before the jitter work

  it('a whole-body bow that comes back up compiles clean; the guard rejects a cut-off bow it cannot return from cleanly', () => {
    const d = load('data/quality/decisions-lively.json').bandai_bow_normal.decision;
    const full = withSeg(d, 0, choiceOf(lib.byId.get('cmu_113_02_bow@0-132')!));
    expect(hardFails(full)).toEqual([]);
    const g = guardSegments(full);
    expect(g.rejected).toEqual([]);
    const half = withSeg(d, 0, choiceOf(lib.byId.get('cmu_113_02_bow@0-47')!));
    const gh = guardSegments(half);
    if (hardFails(half).length) {
      expect(gh.rejected.length).toBe(1);
      expect(gh.decision.beats.some((b) => b.segment)).toBe(false);
    }
    expect(hardFails(gh.decision)).toEqual([]);
  });

  it('walk while waving: a one-arm wave over a walking beat keeps the gait and has no hard fails', () => {
    const d = load('data/quality/decisions-lively.json').bandai_walk_normal.decision;
    const wave = lib.segments.find((s) => s.label === 'wave-right-hand' && s.kind === 'atomic' && !s.startsRest && !s.endsRest) ?? lib.segments.find((s) => s.label === 'wave-right-hand')!;
    const beat = d.beats.find((b) => b.root !== 'stay')!;
    const ww = withSeg(d, beat.beatIndex, choiceOf(wave, { parts: 'one_arm', arm: 'right' }));
    const c = compileClip(ww), c0 = compileClip(d);
    expect(c.real?.[0].joints).toEqual(['r_shoulder', 'r_elbow', 'r_wrist']);
    // the legs still walk (same root travel), the right arm differs
    const end = (x: typeof c) => x.keys[x.keys.length - 1].root;
    expect(Math.hypot(end(c).x - end(c0).x, end(c).z - end(c0).z)).toBeLessThan(0.05);
    expect(hardFails(ww)).toEqual([]);
  });
});

describe('motionlib: answer mapping rules', () => {
  const d = load('data/quality/decisions-lively.json').bandai_bye_normal.decision;
  const ans = (choice: string, p = 0.9): DecisionAnswer => ({ type: 'choice', choice, confidence: p, probabilities: [{ value: choice, probability: p }] } as DecisionAnswer);
  const run = (cands: SegmentMeta[], picks: { seg?: string; parts?: string; mirror?: string }, root: BeatDecision['root'] = 'stay', hand: BeatDecision['hand'] = 'right') => {
    const beats: BeatDecision[] = [{ ...structuredClone(d.beats[0]), root, hand }];
    const asks = [{ beatIndex: beats[0].beatIndex, candidates: cands.map((seg) => ({ seg, score: 5, why: [] }) as ScoredSegment) }];
    const i = beats[0].beatIndex;
    const byName: Record<string, DecisionAnswer> = {
      [segQuestionName(i)]: ans(picks.seg ?? candidateValue(0)), [segSpeedName(i)]: ans('1'), [segPartsName(i)]: ans(picks.parts ?? 'whole_body'),
      [segMirrorName(i)]: ans(picks.mirror ?? 'no'), [segAmpName(i)]: ans('1'),
    };
    mapSegments(beats, asks, byName, lib);
    return beats[0].segment;
  };
  const walk = lib.segments.find((s) => travels(s))!;
  const both = lib.segments.find((s) => s.hand === 'both' && !travels(s) && !s.upperOnly)!;
  const left = lib.segments.find((s) => s.hand === 'left' && !travels(s) && !s.upperOnly)!;
  const upperOnly = lib.segments.find((s) => s.upperOnly)!;

  it("'none' keeps the pose path", () => expect(run([both], { seg: SEG_NONE })).toBeUndefined());
  it('a travelling segment on an in-place beat is dropped', () => expect(run([walk], {})).toBeUndefined());
  it('a moving beat with an in-place segment plays it on the upper body', () => expect(run([both], {}, 'step_forward')?.parts).toBe('upper_body'));
  it('one_arm needs a one-handed segment (or a one-handed beat: its arm of a two-handed recording)', () => {
    expect(run([both], { parts: 'one_arm' }, 'stay', 'both')?.parts).toBe('upper_body');
    const s = run([both], { parts: 'one_arm' }, 'stay', 'right');
    expect(s?.parts).toBe('one_arm');
    expect(s?.arm).toBe('right');
  });
  it('a one-handed beat playing a recording that raises both hands takes only its arm', () => {
    const up = lib.segments.find((x) => x.hand === 'both' && x.tags.includes('raise_left_hand') && x.tags.includes('raise_right_hand') && !travels(x))!;
    const s = run([up], { parts: 'upper_body' }, 'stay', 'right');
    expect(s?.parts).toBe('one_arm');
    expect(s?.arm).toBe('right');
    expect(s?.mirror).toBe(false);
  });
  it("the mirror follows the beat's hand", () => {
    const s = run([left], { parts: 'one_arm', mirror: 'no' }, 'stay', 'right');
    expect(s?.mirror).toBe(true);
    expect(s?.arm).toBe('right');
  });
  it('a take without usable legs is never whole_body', () => expect(run([upperOnly], { parts: 'whole_body' })?.parts).toBe('upper_body'));
});

describe('motionlib: auto mode (per-category gate, docs/defaults.md)', () => {
  const lively = load('data/quality/decisions-lively.json');
  const ans = (choice: string, p = 0.9): DecisionAnswer => ({ type: 'choice', choice, confidence: p, probabilities: [{ value: choice, probability: p }] } as DecisionAnswer);
  it('segment categories follow the judge-pass split', () => {
    expect(segmentCategory('bow')).toBe('whole_body_act');
    expect(segmentCategory('curtsey')).toBe('whole_body_act');
    expect(segmentCategory('shrug')).toBe('whole_body_act');
    expect(segmentCategory('walk')).toBe('locomotion');
    expect(segmentCategory('wave-right-hand')).toBe('arm_gesture');
    expect(segmentCategory('bye')).toBe('arm_gesture');
    expect(segmentCategory('idle')).toBe('idle');
  });
  it('auto asks the motion kind and offers only allowed categories (none for a wave)', () => {
    const bye = lively.bandai_bye_normal.decision;
    const g = segmentQuestions(bye.plan, lib, MOTION_KINDS_AUTO);
    expect(MOTION_KINDS_AUTO).toEqual(['whole_body_act']);
    expect(g.asks.flatMap((a) => a.candidates).every((c) => segmentCategory(c.seg.label) === 'whole_body_act')).toBe(true);
    expect(g.asks.some((a) => a.candidates.some((c) => segmentCategory(c.seg.label) === 'arm_gesture'))).toBe(false);
    const bow = lively.bandai_bow_normal.decision;
    const b = segmentQuestions(bow.plan, lib, MOTION_KINDS_AUTO);
    expect(b.asks.length).toBeGreaterThan(0);
    const names = b.questions.map((q) => q.name);
    expect(names).toContain(motionKindName(b.asks[0].beatIndex));
    const kq = b.questions.find((q) => q.name === motionKindName(b.asks[0].beatIndex))!;
    expect(kq.type === 'choice' && kq.choices.map((c) => c.value)).toEqual([...MOTION_KINDS]);
    // ungated: no motion-kind question
    expect(segmentQuestions(bow.plan, lib).questions.some((q) => q.name.endsWith('__motion_kind'))).toBe(false);
  });
  it('a segment plays only when the beat kind is allowed and matches the segment category', () => {
    const bow = lively.bandai_bow_normal.decision;
    const q = segmentQuestions(bow.plan, lib, MOTION_KINDS_AUTO);
    const i = q.asks[0].beatIndex;
    const run = (kind: string | undefined) => {
      const beats = structuredClone(bow.beats);
      const byName: Record<string, DecisionAnswer> = {
        [segQuestionName(i)]: ans(candidateValue(0)), [segSpeedName(i)]: ans('1'), [segPartsName(i)]: ans('whole_body'), [segMirrorName(i)]: ans('no'), [segAmpName(i)]: ans('1'),
        ...(kind ? { [motionKindName(i)]: ans(kind) } : {}),
      };
      const m = mapSegments(beats, q.asks, byName, lib, MOTION_KINDS_AUTO);
      return { seg: beats.find((b) => b.beatIndex === i)!.segment, m };
    };
    expect(run('whole_body_act').seg).toBeDefined();
    expect(run('whole_body_act').m.picked[i].kind).toBe('whole_body_act');
    expect(run('arm_gesture').seg).toBeUndefined();
    expect(run('styled_walk').seg).toBeUndefined();
    expect(run('plain_walk').seg).toBeUndefined(); // a bow segment is not a walk
    const none = run(undefined);
    expect(none.seg).toBeUndefined();
    expect(none.m.refusals).toContain(motionKindName(i));
  });
  it('the request setting parses booleans, strings and the default', () => {
    expect(parseRealMotion(true)).toBe(true);
    expect(parseRealMotion(false)).toBe(false);
    expect(parseRealMotion('auto')).toBe('auto');
    expect(parseRealMotion(undefined)).toBe(process.env.REAL_MOTION ? parseRealMotion(process.env.REAL_MOTION) : 'auto');
  });
  it('timeline auto: only prompts that ask for simultaneous actions', () => {
    if (process.env.TIMELINE) return;
    expect(parseTimeline(undefined, 'Walks forward while waving')).toBe(true);
    expect(parseTimeline('auto', 'Nods at the same time as clapping')).toBe(true);
    expect(parseTimeline(undefined, 'Bows')).toBe(false);
    expect(parseTimeline(undefined, 'Waves goodbye, then walks away')).toBe(false);
    expect(parseTimeline(true, 'Bows')).toBe(true);
    expect(parseTimeline(false, 'Walks while waving')).toBe(false);
  });
});
