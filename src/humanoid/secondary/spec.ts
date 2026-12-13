// Secondary-motion layer, compile time (docs/secondary.md): turns the decision's setting (or the defaults) into the
// clip's SecondarySpec. Absent result = no layer (the clip compiles exactly as before). Pure, browser-safe.
import type { SequenceDecision } from '../types.js';
import { SECONDARY, SECONDARY_DEFAULTS, isIdentity, resolveSecondary, type SecondaryDecision, type SecondarySpec } from './params.js';

export function secondarySpecOf(
  decision: Pick<SequenceDecision, 'secondary'>,
  opts: { secondary?: SecondaryDecision; noSecondary?: boolean },
  danceWindows: [number, number][],
  accents: [number, number][],
  fade: number,
  cycleLimbs: ['l' | 'r', number, number][] = [],
): SecondarySpec | undefined {
  if (opts.noSecondary || !SECONDARY.enabled) return undefined;
  const setting: SecondaryDecision = SECONDARY.force ? { acting: SECONDARY.force, dance: SECONDARY.force } : opts.secondary ?? decision.secondary ?? {};
  const acting = resolveSecondary(setting.acting, SECONDARY_DEFAULTS.acting);
  const dance = danceWindows.length ? resolveSecondary(setting.dance, SECONDARY_DEFAULTS.dance) : undefined;
  const actingOn = !isIdentity(acting);
  const danceOn = !!dance && !isIdentity(dance);
  if (!actingOn && !danceOn) return undefined;
  return {
    ...(actingOn ? { acting } : {}),
    ...(dance ? { dance, windows: danceWindows.map(([a, b]) => [a, b] as [number, number]), fade } : {}),
    ...(accents.length && danceOn ? { accents } : {}),
    ...(cycleLimbs.length ? { cycleLimbs: cycleLimbs.map(([s, a, b]) => [s, Math.round(a), Math.round(b)] as ['l' | 'r', number, number]) } : {}),
  };
}
