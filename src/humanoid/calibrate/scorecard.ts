// Mocap scorecard headline for one clip when its prompt has a real mocap take (Node; same computation as
// scripts/quality-scorecard.ts: timing / texture / pose / physics components vs the real clip, docs/quality/README.md).
// Prompts are matched to data/mocap/catalog.json (and data/quality/eval-set.json) case-insensitively.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { HumanoidClip, SequenceDecision } from '../types.js';
import { sampleTrace } from '../sample.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../judge/index.js';
import { clipSeries } from '../quality/series.js';
import { clipFeatures, comparePrompt, nearestDistances, poseDescriptors, type ClipFeatures, type PhysicsSummary } from '../quality/metrics.js';
import { promptScore } from '../quality/scorecard.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
interface CatalogEntry { id: string; prompt: string }

let ctx: { byPrompt: Map<string, string>; pool: Float64Array[]; feats: Map<string, ClipFeatures>; phys: Map<string, PhysicsSummary> } | undefined | null;

function physics(clip: HumanoidClip, decision?: SequenceDecision): PhysicsSummary {
  const res = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), decision);
  const fails = res.filter((c) => !c.pass).map((c) => c.name);
  return { passRate: res.filter((c) => c.pass).length / res.length, hardFails: fails.filter((n) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(n)).length, fails };
}

const norm = (p: string) => p.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

function load() {
  if (ctx !== undefined) return ctx;
  const catP = `${ROOT}data/mocap/catalog.json`;
  if (!existsSync(catP)) return (ctx = null);
  const cat = JSON.parse(readFileSync(catP, 'utf8')) as CatalogEntry[];
  const evalP = `${ROOT}data/quality/eval-set.json`;
  const evalItems = existsSync(evalP) ? (JSON.parse(readFileSync(evalP, 'utf8')) as { items: CatalogEntry[] }).items : [];
  const byPrompt = new Map<string, string>();
  const pool: Float64Array[] = [];
  for (const c of [...cat, ...evalItems]) {
    const p = `${ROOT}out/mocap/clips/${c.id}.json`;
    if (!existsSync(p)) continue;
    if (!byPrompt.has(norm(c.prompt))) byPrompt.set(norm(c.prompt), c.id);
  }
  for (const c of cat) {
    const p = `${ROOT}out/mocap/clips/${c.id}.json`;
    if (existsSync(p)) pool.push(...poseDescriptors(clipSeries({ ...(JSON.parse(readFileSync(p, 'utf8')) as HumanoidClip), recorded: true })));
  }
  return (ctx = byPrompt.size ? { byPrompt, pool, feats: new Map(), phys: new Map() } : null);
}

/** The mocap clip id for a prompt, if one exists. */
export function mocapFor(prompt: string): string | undefined {
  return load()?.byPrompt.get(norm(prompt));
}

/** Scorecard headline (0..1, 1 = matches the real take) or undefined when the prompt has no mocap. */
export function scorecardHeadline(clip: HumanoidClip, decision: SequenceDecision | undefined, prompt: string): number | undefined {
  const c = load();
  const id = c?.byPrompt.get(norm(prompt));
  if (!c || !id) return undefined;
  if (!c.feats.has(id)) {
    const real = { ...(JSON.parse(readFileSync(`${ROOT}out/mocap/clips/${id}.json`, 'utf8')) as HumanoidClip), recorded: true };
    c.feats.set(id, clipFeatures(clipSeries(real)));
    c.phys.set(id, physics(real));
  }
  const gs = clipSeries(clip);
  const m = comparePrompt(clipFeatures(gs), c.feats.get(id)!, { genNearest: nearestDistances(poseDescriptors(gs), c.pool) }, { gen: physics(clip, decision), real: c.phys.get(id)! });
  const h = promptScore(m).headline;
  return Number.isFinite(h) ? h : undefined;
}
