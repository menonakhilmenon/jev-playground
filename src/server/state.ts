// Persisted learner state (bandit + tau) in out/state.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { RecipeBandit, type BanditState } from '../learn/bandit.js';
import { TauTuner, type TauOptions } from '../learn/tau.js';

export interface PersistedState {
  version: 1;
  savedAt: string;
  bandit: BanditState;
  tau: { opts: TauOptions; taus: Record<string, number> };
  tauSeries?: number[];
}

export interface Learners {
  bandit: RecipeBandit;
  tau: TauTuner;
  tauSeries: number[];
  loadedFrom?: string;
}

/** `tauOpts` only applies to a fresh start (persisted state carries its own options). */
export function loadLearners(path: string, log: (m: string) => void = () => {}, tauOpts?: TauOptions): Learners {
  if (existsSync(path)) {
    try {
      const s = JSON.parse(readFileSync(path, 'utf8')) as PersistedState;
      const bandit = RecipeBandit.fromJSON(s.bandit);
      const tau = TauTuner.fromJSON(s.tau);
      return { bandit, tau, tauSeries: Array.isArray(s.tauSeries) ? s.tauSeries.slice(-300) : [], loadedFrom: path };
    } catch (e) {
      log(`could not load ${path} (${(e as Error).message}); starting fresh`);
    }
  }
  return { bandit: new RecipeBandit({ seed: Date.now() % 2 ** 31 }), tau: new TauTuner(tauOpts), tauSeries: [] };
}

export function saveLearners(path: string, l: Learners): void {
  mkdirSync(dirname(path), { recursive: true });
  const state: PersistedState = {
    version: 1,
    savedAt: new Date().toISOString(),
    bandit: l.bandit.toJSON(),
    tau: l.tau.toJSON(),
    tauSeries: l.tauSeries.slice(-300),
  };
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, path);
}
