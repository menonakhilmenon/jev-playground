// The staged fast path (docs/staged-fast.md): a prompt a whole-clip staged module claims (swim, flow, mlb, jugyoga,
// fencebowl / floorwall, hop, fishbow, swing, door, ball, greet, gym, table, chores, march, pray, phone, handtool and the
// modules on its run, board / ride / mount, react) is staged by that module for the whole clip, every beat overridden.
// The LLM pipeline before the compile (move-card detection, the script writer, the Decisions call, escalation, script
// repair, self-correct) decides beats the module throws away. stagedClaim asks, before any of that and with no API
// call, whether a module will claim the prompt: it builds the rules plan and the rules decision and asks compile.ts's
// stagedClaimOf, which runs the same wholeClipRuns the compile takes its runs from. The fast path then compiles that
// same rules decision (plus the clip's character: personality and liveliness, staged-fast in server/humanoid.ts), so
// the claim and the compile cannot disagree. HUMANOID_STAGED_FAST=0 restores the old path.
import type { BeatPlan, SequenceDecision } from './types.js';
import { RulesPlanner } from './direct/planner.js';
import { HumanoidRulesProvider } from './direct/rules.js';
import type { PoseOption } from './direct/options.js';
import { poseMeta } from './poses.js';
import { stagedClaimOf, type StagedClaim } from './compile.js';

export type { StagedClaim } from './compile.js';

/** HUMANOID_STAGED_FAST=0 turns the fast path off (the full LLM pipeline for every prompt, as before). */
export function stagedFastOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.HUMANOID_STAGED_FAST !== '0';
}

let POSES: PoseOption[] | undefined;
const planner = new RulesPlanner();
const rules = new HumanoidRulesProvider();

export interface StagedClaimResult {
  claim: StagedClaim;
  /** The rules plan (no API call) the claim was made on. */
  plan: BeatPlan;
  /** The rules decision the claim was made on: the fast path compiles exactly this (plus the clip's character). */
  decision: SequenceDecision;
  /** Wall time of the check (ms). */
  ms: number;
}

/**
 * Does a whole-clip staged module claim this prompt? Local and synchronous (rules plan + rules decision +
 * compile.ts stagedClaimOf); undefined = no module claims it (the full pipeline runs).
 */
export function stagedClaim(prompt: string, seed?: number): StagedClaimResult | undefined {
  const t0 = performance.now();
  POSES ??= poseMeta().map(({ name, part, description }) => ({ name, part, description }));
  const plan: BeatPlan = { ...planner.planSync(prompt), ...(seed !== undefined ? { seed } : {}) };
  const decision = rules.decideSync(plan, POSES);
  const claim = stagedClaimOf(decision);
  return claim ? { claim, plan, decision, ms: performance.now() - t0 } : undefined;
}
