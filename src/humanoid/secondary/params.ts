// Secondary-motion layer (docs/secondary.md): the typed parameter set, presets and how a decision picks them.
// Pure data, browser-safe. The simulation lives in ./simulate.ts, the sample-time application in ./apply.ts.

/** A damped angular spring: natural frequency (Hz) and damping ratio (1 = critically damped, < 1 overshoots). */
export interface SpringParams { hz: number; zeta: number }

/** The chains the layer simulates. */
export const SECONDARY_CHAINS = ['torso', 'head', 'arm', 'forearm'] as const;
export type SecondaryChain = (typeof SECONDARY_CHAINS)[number];
/** Joints of each chain (pelvis -> spine -> chest -> neck -> head; shoulder -> upper arm -> forearm -> hand). */
export const CHAIN_JOINTS = {
  torso: ['spine', 'chest'],
  head: ['neck', 'head'],
  arm: ['l_shoulder', 'r_shoulder'],
  forearm: ['l_elbow', 'r_elbow', 'l_wrist', 'r_wrist'],
} as const satisfies Record<SecondaryChain, readonly string[]>;

/**
 * Every knob of the layer. All gains are dimensionless multipliers (0 = that effect off, 1 = the calibrated amount,
 * values up to ~2 are sane); springs are per chain. `SecondaryParams` with every gain at 0 is the identity.
 */
export interface SecondaryParams {
  /** Per-chain spring (stiffness as natural frequency, damping ratio). Lower hz = looser, lags more; zeta < 1 overshoots. */
  springs: Record<SecondaryChain, SpringParams>;
  /**
   * Inertial coupling to the linear acceleration of each segment's parent joint (pelvis bounce, chest sway, upper-arm
   * swing): the segment's centre of mass lags the acceleration and springs back. 1 = calibrated compliance.
   */
  inertia: number;
  /** Extra weight on the VERTICAL part of that acceleration (the footwork bounce felt by torso, head and arms). */
  bounceCoupling: number;
  /**
   * Explicit follow-through delay at the distal end of each chain, ms (head and hands trail by `lag`, the chest by
   * ~0.2 lag, the elbows by ~0.6 lag; the overlap shares of sample.ts OVERLAP_CHAIN).
   */
  lag: number;
  /** Hip-shoulder counter-rotation on weight shifts: pelvis yaw + roll toward the weight foot, chest counters. */
  counterRotation: number;
  /** Head stabilisation: 0 = the head rides the chest rigidly, 1 = it resists the chest's rotation and catches up late. */
  headLag: number;
  /** Arm momentum: the arm joints resist their own angular acceleration (drag on swings, overshoot + settle on hits). */
  armMomentum: number;
  /** Chest pop on accents (dance counts, accented footwork): peak chest extension, degrees. */
  accentPop: number;
}

export const SECONDARY_PRESETS = ['off', 'subtle', 'natural', 'dancer'] as const;
export type SecondaryPreset = (typeof SECONDARY_PRESETS)[number];

const SPR = (hz: number, zeta: number): SpringParams => ({ hz, zeta });

/** Calibrated presets. 'off' is the identity (the clip compiles byte-identically to a clip without the layer). */
export const PRESET_PARAMS: Record<SecondaryPreset, SecondaryParams> = {
  off: {
    springs: { torso: SPR(3, 0.7), head: SPR(2.5, 0.6), arm: SPR(3, 0.5), forearm: SPR(4, 0.45) },
    inertia: 0, bounceCoupling: 0, lag: 0, counterRotation: 0, headLag: 0, armMomentum: 0, accentPop: 0,
  },
  subtle: {
    springs: { torso: SPR(3.2, 0.75), head: SPR(2.8, 0.9), arm: SPR(3.4, 0.6), forearm: SPR(4.2, 0.55) },
    inertia: 0.5, bounceCoupling: 0.5, lag: 0, counterRotation: 0.4, headLag: 0.35, armMomentum: 0.35, accentPop: 0,
  },
  natural: {
    springs: { torso: SPR(2.8, 0.65), head: SPR(2.4, 0.85), arm: SPR(3, 0.5), forearm: SPR(3.8, 0.45) },
    inertia: 1, bounceCoupling: 1, lag: 20, counterRotation: 0.8, headLag: 0.6, armMomentum: 0.7, accentPop: 1,
  },
  dancer: {
    // forearm zeta 0.7 (was 0.4): at 0.4 the forearm rang against the gallop's bounce and stepped the elbow and wrist
    // speed ~40 times in a 9 s Gangnam (docs/jitter.md); the arm keeps its overshoot
    springs: { torso: SPR(2.6, 0.55), head: SPR(2.2, 0.8), arm: SPR(2.8, 0.42), forearm: SPR(3.6, 0.7) },
    inertia: 1.2, bounceCoupling: 1.4, lag: 0, counterRotation: 1, headLag: 0.75, armMomentum: 1, accentPop: 2.5,
  },
};

/** A preset name, or a preset with overrides (the critic's edit space), or a full parameter set. */
export type SecondarySetting = SecondaryPreset | (Partial<Omit<SecondaryParams, 'springs'>> & { preset?: SecondaryPreset; springs?: Partial<Record<SecondaryChain, Partial<SpringParams>>> });

/**
 * `SequenceDecision.secondary`: the layer's setting for the clip's acting beats and for its dance runs (dance-mode
 * beats on the beat grid). Either field absent = the default (SECONDARY_DEFAULTS). Absent object = defaults for both.
 */
export interface SecondaryDecision { acting?: SecondarySetting; dance?: SecondarySetting }

/**
 * Defaults chosen by measurement (docs/secondary.md#defaults): dance runs 'dancer' (Gangnam combined 0.379 -> 0.420,
 * astra 8-0; other dances astra 5-2 with lag 0); acting 'off' (eval20 astra preferred the layer off 9-3 / 10-7).
 */
export const SECONDARY_DEFAULTS: { acting: SecondaryPreset; dance: SecondaryPreset } = { acting: 'off', dance: 'dancer' };

const ENV = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HUMANOID_SECONDARY;
/**
 * Global switch for A/B runs (Node env HUMANOID_SECONDARY): '0' / 'off' = no layer (every clip compiles as before the
 * layer existed); a preset name forces that preset for acting AND dance on every compile (overrides the decision).
 */
export const SECONDARY: { enabled: boolean; force?: SecondaryPreset } = {
  enabled: ENV !== '0' && ENV !== 'off',
  ...((SECONDARY_PRESETS as readonly string[]).includes(ENV ?? '') && ENV !== 'off' ? { force: ENV as SecondaryPreset } : {}),
};

/** Resolve a setting (preset / overrides) to a full parameter set. */
export function resolveSecondary(s: SecondarySetting | undefined, fallback: SecondaryPreset): SecondaryParams {
  if (s === undefined) return clone(PRESET_PARAMS[fallback]);
  if (typeof s === 'string') return clone(PRESET_PARAMS[(SECONDARY_PRESETS as readonly string[]).includes(s) ? s : fallback]);
  const base = clone(PRESET_PARAMS[s.preset ?? fallback]);
  const { preset: _p, springs, ...rest } = s;
  for (const [k, v] of Object.entries(rest)) if (typeof v === 'number' && Number.isFinite(v)) (base as unknown as Record<string, number>)[k] = v;
  for (const c of SECONDARY_CHAINS) {
    const o = springs?.[c];
    if (o?.hz !== undefined && Number.isFinite(o.hz)) base.springs[c].hz = o.hz;
    if (o?.zeta !== undefined && Number.isFinite(o.zeta)) base.springs[c].zeta = o.zeta;
  }
  return sanitize(base);
}

/** Clamp to the safe ranges (springs 0.8..8 Hz, zeta 0.2..1.5, gains 0..2.5, lag 0..120 ms, pop 0..8 deg). */
export function sanitize(p: SecondaryParams): SecondaryParams {
  const c = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));
  for (const ch of SECONDARY_CHAINS) p.springs[ch] = { hz: c(p.springs[ch].hz, 0.8, 8), zeta: c(p.springs[ch].zeta, 0.2, 1.5) };
  p.inertia = c(p.inertia, 0, 2.5);
  p.bounceCoupling = c(p.bounceCoupling, 0, 2.5);
  p.counterRotation = c(p.counterRotation, 0, 2.5);
  p.headLag = c(p.headLag, 0, 1.5);
  p.armMomentum = c(p.armMomentum, 0, 2.5);
  p.lag = c(p.lag, 0, 120);
  p.accentPop = c(p.accentPop, 0, 8);
  return p;
}

/** True when the parameters do nothing (every gain 0). */
export function isIdentity(p: SecondaryParams): boolean {
  return !(p.inertia > 0 || p.counterRotation > 0 || p.headLag > 0 || p.armMomentum > 0 || p.lag > 0 || p.accentPop > 0);
}

const clone = (p: SecondaryParams): SecondaryParams => ({ ...p, springs: Object.fromEntries(SECONDARY_CHAINS.map((c) => [c, { ...p.springs[c] }])) as Record<SecondaryChain, SpringParams> });

/**
 * What the compiler stores on the clip (`CompiledClip.secondary`): resolved parameters for acting time and for dance
 * windows (`dance` absent = no dance run or the same as acting). Absent on the clip = no layer (sampling unchanged).
 */
export interface SecondarySpec {
  acting?: SecondaryParams;
  dance?: SecondaryParams;
  /** Dance windows [t0, t1] ms (the run's real-motion windows), blended in/out over `fade` ms. */
  windows?: [number, number][];
  fade?: number;
  /** Accent times (ms) with strength (1 = an accented count): the chest pop impulses. */
  accents?: [number, number][];
  /**
   * Cycle-driven limbs (docs/jitter.md "Cycle-driven limbs"): [side, t0, t1] ms while an arm follows a cycle's path (an
   * overhead circle). There its springs get a damped, reduced drive and it holds its path against the trunk's own
   * secondary motion (SEC_K.cycle*), faded in and out over CYCLE_LIMB_FADE_MS.
   */
  cycleLimbs?: ['l' | 'r', number, number][];
}
