// Joint-angle coupling (docs/coupling.md): the setting on a decision / request / compile, its presets, and the env
// override for A/B runs. Pure, browser-safe.
import { COUPLING_GROUPS, type CouplingGroup } from './model.js';

export const COUPLING_LEVELS = ['off', 'low', 'mocap', 'high'] as const;
export type CouplingLevel = (typeof COUPLING_LEVELS)[number];
/** Gain per level: 1 = the mocap conditional model at its measured confidence. */
export const LEVEL_GAIN: Record<CouplingLevel, number> = { off: 0, low: 0.5, mocap: 1, high: 1.5 };

/**
 * How the learned conditional model meets the clip's own motion on a free DOF:
 *  - 'recouple' (default): replace the part of the DOF's dynamic motion that the clip's parents already explain (a
 *    per-clip regression on the same features) with the mocap model's prediction. The clip's independent motion is
 *    kept, and coupling the engine already has (gait counter-rotation, lively contrapposto) is re-scaled, not added.
 *  - 'nudge': move the DOF's dynamic part toward the mocap conditional mean (damps independent motion).
 *  - 'add': add the mocap prediction on top (double-counts any coupling the engine already has).
 */
export type CouplingMode = 'recouple' | 'nudge' | 'add';

export interface CouplingSetting {
  /** (a) per-group strength of the learned conditional model (absent group = off) */
  groups?: Partial<Record<CouplingGroup, CouplingLevel | number>>;
  /** (b) overlap timing from the mocap onset lags instead of the engine's share chain (sample.ts overlapDelays) */
  timing?: boolean;
  mode?: CouplingMode;
}
/** Request / UI value: 'on' = COUPLING_ON, 'off' = none, or an explicit setting (ablations, the decision model). */
export type CouplingRequest = 'off' | 'on' | CouplingSetting;

export interface ResolvedCoupling { gains: Record<CouplingGroup, number>; timing: boolean; mode: CouplingMode }

/** The "on" preset (docs/coupling.md: the measured best configuration). */
export const COUPLING_ON: CouplingSetting = { groups: { trunk: 'mocap', arms: 'mocap', forearms: 'mocap' }, timing: false, mode: 'recouple' };
/** Default when neither the request, the decision nor the env sets one: off (docs/coupling.md, measured). */
export const COUPLING_DEFAULT: CouplingRequest = 'off';

const env = () => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};

/**
 * Env HUMANOID_COUPLING (A/B): 'off' | 'on' | tokens separated by ',' or '+':
 *   a            every group at mocap         a=low|mocap|high   every group at that level
 *   trunk=high   one group (trunk, head, arms, forearms)          b   mocap timing (overlap lags)
 *   mode=nudge|add|recouple
 */
export function parseCouplingEnv(v: string | undefined): CouplingRequest | undefined {
  if (!v) return undefined;
  if (v === 'off' || v === '0') return 'off';
  if (v === 'on' || v === '1') return 'on';
  const s: CouplingSetting = { groups: {} };
  for (const tok of v.split(/[,+]/).map((x) => x.trim()).filter(Boolean)) {
    const [k, val] = tok.split('=');
    if (k === 'b') s.timing = true;
    else if (k === 'a') for (const g of COUPLING_GROUPS) s.groups![g] = (val as CouplingLevel) ?? 'mocap';
    else if ((COUPLING_GROUPS as readonly string[]).includes(k)) s.groups![k as CouplingGroup] = isNaN(Number(val)) ? ((val as CouplingLevel) ?? 'mocap') : Number(val);
    else if (k === 'mode') s.mode = val as CouplingMode;
  }
  return s;
}

const gainOf = (x: CouplingLevel | number | undefined) => (typeof x === 'number' ? Math.max(0, Math.min(2, x)) : x ? LEVEL_GAIN[x] ?? 0 : 0);

/**
 * The effective coupling for one compile: CompileOptions.coupling, else the env override, else the decision's, else
 * COUPLING_DEFAULT. Undefined = no coupling at all (the clip compiles exactly as before the layer).
 */
export function resolveCoupling(decisionSetting: CouplingRequest | undefined, optSetting?: CouplingRequest | null): ResolvedCoupling | undefined {
  if (optSetting === null) return undefined;
  const r = optSetting ?? parseCouplingEnv(env().HUMANOID_COUPLING) ?? decisionSetting ?? COUPLING_DEFAULT;
  if (r === 'off') return undefined;
  const s = r === 'on' ? COUPLING_ON : r;
  const gains = Object.fromEntries(COUPLING_GROUPS.map((g) => [g, gainOf(s.groups?.[g])])) as Record<CouplingGroup, number>;
  const timing = !!s.timing;
  if (!timing && COUPLING_GROUPS.every((g) => gains[g] <= 0)) return undefined;
  return { gains, timing, mode: s.mode ?? 'recouple' };
}

/** Request field coupling: 'on' | 'off' | a setting object; anything else = absent (the default applies). */
export function parseCouplingRequest(v: unknown): CouplingRequest | undefined {
  if (v === 'on' || v === true) return 'on';
  if (v === 'off' || v === false) return 'off';
  if (v && typeof v === 'object') return v as CouplingSetting;
  return undefined;
}
