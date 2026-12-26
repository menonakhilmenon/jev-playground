// The prompt critic's switch (docs/gen-bench.md "Prompt critic"), apart from prompt-critic.ts so the request parser
// (server/humanoid-logic.ts) does not load the judge and the renderer's dependencies.

/** Whether the step runs when the request does not say (HUMANOID_PROMPT_CRITIC unset). */
export const PROMPT_CRITIC_DEFAULT = false;
/** HUMANOID_PROMPT_CRITIC: 0 / off = skip the step; 1 / on = run it (read at call time); unset = PROMPT_CRITIC_DEFAULT. */
export function promptCriticOn(env: Record<string, string | undefined> = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}): boolean {
  const v = env.HUMANOID_PROMPT_CRITIC;
  if (v === undefined || v === '') return PROMPT_CRITIC_DEFAULT;
  return !/^(0|off|false|no)$/i.test(v);
}
