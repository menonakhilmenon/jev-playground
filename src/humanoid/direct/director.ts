// Common interfaces for humanoid directors (things that turn a BeatPlan into a SequenceDecision).
import type { DecisionSource } from '../../types.js';
import type { Beat, BeatDecision, BeatPlan, SequenceDecision } from '../types.js';
import type { PoseOption } from './options.js';

export interface HumanoidDirector {
  name: string;
  decide(plan: BeatPlan, poses: PoseOption[]): Promise<SequenceDecision>;
}

/** Result of re-deciding a subset of beats (System 2 escalation). */
export interface BeatsDecision {
  beats: BeatDecision[];
  latencyMs: number;
  costUsd?: number;
  inputTokens?: number;
  raw?: unknown;
}

/** A director that can re-decide only some beats, given what was already picked for the others. */
export interface BeatEscalator {
  name: string;
  decideBeats(plan: BeatPlan, poses: PoseOption[], beatIndices: number[], context?: BeatDecision[]): Promise<BeatsDecision>;
}

export interface Planner {
  name: string;
  plan(prompt: string): Promise<BeatPlan>;
}

/** Context passed to the router's per-beat hooks (tau lookup, bandit override). */
export interface BeatContext {
  key: string;
  beat: Beat;
  plan: BeatPlan;
}

export type BeatSource = DecisionSource;
