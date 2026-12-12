// Gold-label scoring for data/humanoid-prompts.json.
import type { BodyPart, SequenceDecision, Tempo } from '../types.js';
import { resolvePoses } from '../poses.js';

export interface GoldPick {
  /** 0-based Beat.index, or 'any' (default) to match any beat. */
  beat?: number | 'any';
  part: BodyPart | 'root';
  anyOf: string[];
}

export interface HumanoidGold {
  beatsRange: [number, number];
  mustInclude: GoldPick[];
  mustNotInclude?: GoldPick[];
  /** At least one beat must use this tempo. */
  tempo?: Tempo;
}

export interface HumanoidPromptCase {
  id: string;
  category: string;
  prompt: string;
  gold: HumanoidGold;
}

export interface GoldScore {
  beatsInRange: boolean;
  mustHits: number;
  mustTotal: number;
  violations: number;
  notTotal: number;
  tempoOk?: boolean;
  missed: GoldPick[];
  violated: GoldPick[];
}

/** Scored on the RENDERED poses: inactive (masked) parts hold their previous pose, see poses.ts resolvePoses. */
function matches(d: SequenceDecision, g: GoldPick): boolean {
  const sorted = [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex);
  const eff = resolvePoses(sorted);
  return sorted.some((b, i) => (g.beat === undefined || g.beat === 'any' || b.beatIndex === g.beat) && g.anyOf.includes(g.part === 'root' ? b.root : eff[i][g.part]));
}

export function scoreGold(d: SequenceDecision, gold: HumanoidGold): GoldScore {
  const missed = gold.mustInclude.filter((g) => !matches(d, g));
  const violated = (gold.mustNotInclude ?? []).filter((g) => matches(d, g));
  return {
    beatsInRange: d.plan.beats.length >= gold.beatsRange[0] && d.plan.beats.length <= gold.beatsRange[1],
    mustHits: gold.mustInclude.length - missed.length,
    mustTotal: gold.mustInclude.length,
    violations: violated.length,
    notTotal: (gold.mustNotInclude ?? []).length,
    ...(gold.tempo ? { tempoOk: d.beats.some((b) => b.tempo === gold.tempo) } : {}),
    missed,
    violated,
  };
}
