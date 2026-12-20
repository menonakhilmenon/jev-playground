// Shared by scripts/videoguide-gt.ts and scripts/videoguide-e2e.ts: run the video-guided variants on one frame
// sequence with caching (decision-model answers per sequence / rep / frame in out/video-guided/cache/<seq>.json).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { BodyPart } from '../src/humanoid/types.js';
import type { CompiledClip } from '../src/humanoid/compile.js';
import type { Capturer } from '../src/humanoid/capture.js';
import { poseClip } from '../src/humanoid/imagekeys/ledger.js';
import {
  chooseKeys, readKeyFrames, variantA, variantBClip, variantCClip, variantCSelectClip, variantD, verifyKeyFrames, videoMotion,
  type ChooseRun, type Spend, type VideoInput,
} from '../src/humanoid/videoguide/pipeline.js';
import type { BinsReading, FillPart, FillPolicy } from '../src/humanoid/videoguide/fill.js';

/** Per-part fill-in ablations (theory policy restricted to these fills). */
export const ABLATIONS: Record<string, FillPart[]> = {
  'B:head': ['head'], 'B:trunk': ['trunk'], 'B:knee': ['knee'], 'B:lowvis': ['lowvis'], 'B:head+trunk': ['head', 'trunk'], 'B:head+trunk+knee': ['head', 'trunk', 'knee'],
};
import type { KeyPick } from '../src/humanoid/videoguide/keys.js';
import type { VideoMotion } from '../src/humanoid/videoguide/motion.js';

export const OUT = 'out/video-guided';
mkdirSync(`${OUT}/cache`, { recursive: true });

export interface SeqCache {
  bins: Record<string, Record<number, BinsReading>>; // rep -> frame -> reading
  verify: Record<string, Record<number, Record<BodyPart, number>>>;
  choose: Record<string, ChooseRun>;
  spend: Record<string, Spend[]>; // rep -> spend rows
}

export function loadCache(seq: string): SeqCache {
  const p = `${OUT}/cache/${seq}.json`;
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : { bins: {}, verify: {}, choose: {}, spend: {} };
}
export function saveCache(seq: string, c: SeqCache) {
  writeFileSync(`${OUT}/cache/${seq}.json`, JSON.stringify(c));
}

export interface VariantSet {
  motion: VideoMotion;
  keysA: KeyPick[];
  A: CompiledClip;
  D: CompiledClip;
  B?: CompiledClip;
  Bh?: CompiledClip; // hybrid policy
  Bv?: CompiledClip; // verified policy
  C?: CompiledClip;
  Cs?: CompiledClip; // DM keys at video times
  /** Per-part fill ablations (same readings as B): name -> clip. */
  ablate?: Record<string, CompiledClip>;
  choose?: ChooseRun;
  spend: Spend[];
  timing: { motionMs: number };
}

/** Free variants (A, D) and, with `paid`, B / Bh / Bv / C / Cs for rep `rep`. */
export async function runSequence(seq: string, v: VideoInput, opts: { paid: boolean; rep: number; capturer?: Capturer; policies?: FillPolicy[]; withChoose?: boolean }): Promise<VariantSet> {
  const t0 = performance.now();
  const motion = videoMotion(v);
  const { clip: A, keys: keysA } = variantA(v, motion);
  const D = variantD(v, motion);
  const motionMs = performance.now() - t0;
  const out: VariantSet = { motion, keysA, A, D, spend: [], timing: { motionMs } };
  if (!opts.paid) return out;
  const cache = loadCache(seq);
  const rk = String(opts.rep);
  const bins = (cache.bins[rk] ??= {});
  const spend = (cache.spend[rk] ??= []);
  const before = spend.length;
  let choose = cache.choose[rk];
  if (opts.withChoose !== false && !choose) {
    choose = await chooseKeys(v, motion);
    cache.choose[rk] = choose;
    spend.push(...choose.spend);
  }
  const frames = [...keysA.map((k) => k.index), ...(choose?.keep ?? [])];
  await readKeyFrames(v, frames, bins, spend);
  const policies = opts.policies ?? ['theory', 'hybrid', 'verified'];
  let verify: Record<number, Record<BodyPart, number>> | undefined;
  if (policies.includes('verified') && opts.capturer) {
    verify = (cache.verify[rk] ??= {});
    const cap = opts.capturer;
    await verifyKeyFrames(v, motion, keysA.map((k) => k.index), async (i) => {
      const f = motion.frames[i];
      const [png] = await cap.frames(poseClip(`vg-${seq}-${i}`, f.joints, { yaw: f.root.yaw }), [0], { view: 'front', width: 360, height: 540 });
      return png;
    }, verify, spend);
  }
  saveCache(seq, cache);
  out.B = variantBClip(v, motion, keysA, bins, 'theory');
  out.ablate = Object.fromEntries((Object.entries(ABLATIONS) as Array<[string, FillPart[]]>).map(([n, parts]) => [n, variantBClip(v, motion, keysA, bins, 'theory', undefined, parts)]));
  if (policies.includes('hybrid')) out.Bh = variantBClip(v, motion, keysA, bins, 'hybrid');
  if (verify) out.Bv = variantBClip(v, motion, keysA, bins, 'verified', verify);
  if (choose) {
    out.C = variantCClip(v, motion, choose, bins, 'theory');
    out.Cs = variantCSelectClip(v, motion, choose, bins, 'theory');
    out.choose = choose;
  }
  out.spend = spend.slice(0, Math.max(0, spend.length)).filter((_, i) => i >= 0);
  void before;
  return out;
}

// ---------------- stats ----------------
export const mean = (xs: number[]) => { const f = xs.filter(Number.isFinite); return f.length ? f.reduce((a, b) => a + b, 0) / f.length : NaN; };
export function bootCI(xs: number[], n = 4000, seed = 1): [number, number] {
  const f = xs.filter(Number.isFinite);
  if (f.length < 2) return [NaN, NaN];
  let s = seed >>> 0;
  const r = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const ms: number[] = [];
  for (let i = 0; i < n; i++) { let a = 0; for (let k = 0; k < f.length; k++) a += f[Math.floor(r() * f.length)]; ms.push(a / f.length); }
  ms.sort((a, b) => a - b);
  return [ms[Math.floor(0.025 * n)], ms[Math.floor(0.975 * n)]];
}
export const fmt = (x: number | undefined, d = 1) => (x === undefined || !Number.isFinite(x) ? '–' : x.toFixed(d));
export const fmtCI = (ci: [number, number], d = 1) => `[${fmt(ci[0], d)}, ${fmt(ci[1], d)}]`;
