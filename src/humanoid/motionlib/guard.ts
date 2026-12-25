// Tier 1 guard for real motion: a segment is rejected when its adapted, blended version makes the clip fail a hard
// Tier 1 check (floor penetration, limb through body, bone length) that the pose path does not fail. Pure.
import type { SequenceDecision } from '../types.js';
import { compileClipDetailed } from '../compile.js';
import { sampleTrace } from '../sample.js';
import { checkFastOn, HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../judge/checks.js';

export interface GuardResult {
  decision: SequenceDecision;
  /** Beats whose segment was removed, with the failing check. */
  rejected: Array<{ beatIndex: number; segment: string; check: string; detail?: string }>;
}

function hardFails(decision: SequenceDecision, noSegments: boolean) {
  const clip = compileClipDetailed(decision, { noSegments }).clip;
  const trace = sampleTrace(clip, recommendedSampleCount(clip));
  // (fast: only the hard checks are computed; the results are the same)
  return runHumanoidChecks(clip, trace, decision, checkFastOn() ? { only: HUMANOID_HARD_CHECKS } : {}).filter((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name));
}

export function guardSegments(decision: SequenceDecision, maxRounds = 4): GuardResult {
  const rejected: GuardResult['rejected'] = [];
  if (!decision.beats.some((b) => b.segment)) return { decision, rejected };
  const base = new Set(hardFails(decision, true).map((c) => c.name));
  let cur = decision;
  for (let round = 0; round < maxRounds; round++) {
    const fails = hardFails(cur, false).filter((c) => !base.has(c.name));
    if (!fails.length) break;
    const segBeats = cur.beats.filter((b) => b.segment).map((b) => b.beatIndex);
    if (!segBeats.length) break;
    const blamed = new Set<number>();
    for (const f of fails) for (const b of f.beats ?? []) if (segBeats.includes(b)) blamed.add(b);
    // unattributed (or attributed to a pose beat next to a segment): drop the segments one at a time, last first
    if (!blamed.size) blamed.add(segBeats[segBeats.length - 1]);
    cur = {
      ...cur,
      beats: cur.beats.map((b) => {
        if (!b.segment || !blamed.has(b.beatIndex)) return b;
        const f = fails[0];
        rejected.push({ beatIndex: b.beatIndex, segment: b.segment.id, check: f.name, detail: f.detail });
        const { segment: _drop, ...rest } = b;
        return rest;
      }),
    };
  }
  return { decision: cur, rejected };
}
