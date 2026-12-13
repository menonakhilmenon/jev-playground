// Node-only: assembles the realism training corpus (source clips + labels + groups) deterministically from
// out/mocap/clips (real mocap), recorded SequenceDecisions and the random sampler. Used by scripts/realism-*.ts.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HumanoidClip, SequenceDecision } from '../types.js';
import { compileClipDetailed } from '../compile.js';
import { DEMO_DECISIONS, makeDecision } from '../demo.js';
import { compressClip, freezeClip, keyframeClip, mirrorClip, mulberry32, randomDecision, SAMPLER_CONFIGS, seedOf, syncClip } from './augment.js';

export type ItemKind = 'real' | 'mirror' | 'gen' | 'gen_legacy' | 'keyframe' | 'compress' | 'freeze' | 'sync';
export const HARD_KINDS: ItemKind[] = ['keyframe', 'compress', 'freeze', 'sync'];
export const EASY_KINDS: ItemKind[] = ['gen', 'gen_legacy'];

export interface CorpusItem {
  key: string;
  clip: HumanoidClip;
  label: 0 | 1;
  kind: ItemKind;
  group: string;
  /** Real source clip (for leave-one-clip-out pose distance); undefined for generated clips. */
  source?: string;
  /** Inserted frozen holds (freeze variant): windows must overlap one. */
  holds?: Array<[number, number]>;
}

export const ROOT = process.cwd();
export const REAL_DIR = join(ROOT, 'out/mocap/clips');

export function loadRealClips(): HumanoidClip[] {
  if (!existsSync(REAL_DIR)) throw new Error(`${REAL_DIR} missing: run npx tsx scripts/mocap-convert.ts`);
  return readdirSync(REAL_DIR).filter((f) => f.endsWith('.json')).sort().map((f) => ({ ...(JSON.parse(readFileSync(join(REAL_DIR, f), 'utf8')) as HumanoidClip), recorded: true }));
}

export interface RecordedDecision { group: string; decision: SequenceDecision; legacyClip?: HumanoidClip }

/** Recorded real SequenceDecisions: mocap-eval generations, quality decisions, probe slot picks, demo decisions. */
export function loadRecordedDecisions(): RecordedDecision[] {
  const out: RecordedDecision[] = [];
  const read = (p: string) => (existsSync(join(ROOT, p)) ? JSON.parse(readFileSync(join(ROOT, p), 'utf8')) : undefined);
  const gen = read('out/mocap/eval/gen/generated.json') as Array<{ clipId: string; mode: string; decision: SequenceDecision; clip: HumanoidClip }> | undefined;
  for (const g of gen ?? []) out.push({ group: `mocapgen:${g.clipId}`, decision: g.decision, legacyClip: { ...g.clip, id: `${g.clipId}~gen-${g.mode}` } });
  const q = read('data/quality/decisions.json') as { entries?: Record<string, { decision: SequenceDecision }> } | undefined;
  for (const [k, e] of Object.entries(q?.entries ?? {})) if (e?.decision?.beats) out.push({ group: `quality:${k}`, decision: e.decision });
  const probe = read('out/humanoid-probe.json') as { results?: Array<{ id: string; prompt: string; modes: Record<string, { slots?: Record<string, string> }> }> } | undefined;
  for (const r of probe?.results ?? []) {
    const seen = new Set<string>();
    for (const m of Object.values(r.modes ?? {})) {
      const d = slotsToDecision(r.prompt, m.slots);
      if (!d) continue;
      const sig = JSON.stringify(d.beats.map((b) => [b.poses, b.root, b.tempo, b.easing, b.hold, b.active ?? null]));
      if (seen.has(sig)) continue;
      seen.add(sig);
      out.push({ group: `probe:${r.id}`, decision: d });
    }
  }
  for (const [k, d] of Object.entries(DEMO_DECISIONS)) out.push({ group: `demo:${k}`, decision: d });
  return out;
}

function slotsToDecision(prompt: string, slots?: Record<string, string>): SequenceDecision | undefined {
  if (!slots) return undefined;
  const beats = new Map<number, Record<string, string>>();
  for (const [k, v] of Object.entries(slots)) {
    const m = /^b(\d+)__(\w+)$/.exec(k);
    if (!m) continue;
    const i = Number(m[1]);
    if (!beats.has(i)) beats.set(i, {});
    beats.get(i)![m[2]] = v;
  }
  if (!beats.size) return undefined;
  const specs = [...beats.entries()].sort((a, b) => a[0] - b[0]).map(([i, s]) => ({ phrase: `beat ${i}`, ...s })) as Parameters<typeof makeDecision>[1];
  return makeDecision(prompt, specs);
}

export const RANDOM_PER_CONFIG = 30;

/** All corpus items. Hard negatives use seeds derived from the clip id (deterministic). */
export function buildCorpus(opts: { randomPerConfig?: number } = {}): CorpusItem[] {
  const items: CorpusItem[] = [];
  for (const real of loadRealClips()) {
    const g = `real:${real.id}`;
    const rng = mulberry32(seedOf(real.id));
    items.push({ key: real.id, clip: real, label: 1, kind: 'real', group: g, source: real.id });
    const mir = mirrorClip(real);
    items.push({ key: mir.id, clip: mir, label: 1, kind: 'mirror', group: g, source: real.id });
    // Hard negatives alternate between the clip and its mirror so both sides of the body are represented.
    const base = (i: number) => (i % 2 ? mir : real);
    items.push({ key: real.id + '~keyframe', clip: keyframeClip(base(0), rng), label: 0, kind: 'keyframe', group: g, source: real.id });
    items.push({ key: real.id + '~compress', clip: compressClip(base(1), 2), label: 0, kind: 'compress', group: g, source: real.id });
    const fr = freezeClip(base(0), rng);
    items.push({ key: real.id + '~freeze', clip: fr.clip, label: 0, kind: 'freeze', group: g, source: real.id, holds: fr.holds });
    items.push({ key: real.id + '~sync', clip: syncClip(base(1), rng), label: 0, kind: 'sync', group: g, source: real.id });
  }
  const recorded = loadRecordedDecisions();
  recorded.forEach((r, i) => {
    for (const overlap of [0, undefined]) {
      try {
        const { clip } = compileClipDetailed(r.decision, overlap === undefined ? {} : { overlap });
        items.push({ key: `${r.group}#${i}~ov${overlap ?? 'def'}`, clip, label: 0, kind: 'gen', group: r.group });
      } catch { /* skip uncompilable */ }
    }
    if (r.legacyClip) items.push({ key: r.legacyClip.id, clip: r.legacyClip, label: 0, kind: 'gen_legacy', group: r.group });
  });
  const per = opts.randomPerConfig ?? RANDOM_PER_CONFIG;
  for (const cfg of SAMPLER_CONFIGS) {
    const rng = mulberry32(seedOf('sampler:' + cfg.id));
    for (let k = 0; k < per; k++) {
      const d = randomDecision(cfg, rng, `random ${cfg.id} ${k}`);
      const overlap = k % 2 ? 0 : undefined;
      const { clip } = compileClipDetailed(d, overlap === undefined ? {} : { overlap });
      items.push({ key: `rand:${cfg.id}#${k}`, clip, label: 0, kind: 'gen', group: `rand:${cfg.id}` });
    }
  }
  return items;
}

/** Window lengths are drawn uniformly from this range (continuous, so length itself carries no class signal). */
export const WINDOW_LENGTH_RANGE_MS: [number, number] = [1500, 4000];

/** Overlapping windows [t0, t1] (ms) for one corpus item: random 1.5-4 s length per start, stride 0.5 s (1 s for hard negatives). */
export function itemWindows(item: CorpusItem): Array<[number, number]> {
  const rng = mulberry32(seedOf('win:' + item.key));
  const D = item.clip.durationMs;
  const stride = HARD_KINDS.includes(item.kind) ? 1000 : 500;
  const out: Array<[number, number]> = [];
  if (D < 1200) return out;
  for (let s = 0; s < D; s += stride) {
    const L = Math.round(WINDOW_LENGTH_RANGE_MS[0] + rng() * (WINDOW_LENGTH_RANGE_MS[1] - WINDOW_LENGTH_RANGE_MS[0]));
    if (s === 0 && D <= L) { out.push([0, D]); break; }
    if (s + L > D) continue;
    out.push([s, s + L]);
  }
  if (!out.length) out.push([0, D]);
  if (item.holds) return out.filter(([a, b]) => item.holds!.some(([h0, h1]) => Math.min(b, h1) - Math.max(a, h0) >= 300));
  return out;
}
