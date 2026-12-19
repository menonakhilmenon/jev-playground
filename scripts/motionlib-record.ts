// Re-record decisions WITH the real-motion questions (docs/motionlib.md), reusing the recorded scripts so only System 1
// changes. Output is a scorecard-compatible decisions file (scripts/quality-scorecard.ts --decisions <file>).
//
//   npx tsx scripts/motionlib-record.ts --set eval20|broad57 --exclude none|take|performer_action [--out <file>] [--only id,id] [--lib dir]
//
// eval20 : plans from data/quality/decisions-lively.json   -> data/quality/decisions-motionlib[-<exclude>].json
// broad57: plans from out/blandness/decisions-broad-lively.json -> out/motionlib/decisions-broad-motionlib[-<exclude>].json
// --exclude: leakage exclusion for each prompt's real reference clip: 'take' = never retrieve that clip; 'performer_action' =
//            also no other take of the same action by the same performer (Bandai dataset / CMU subject). 'none' = no exclusion.
// Paid: Decisions API (~$0.001/prompt) + LLM escalation / script repair as in the scorecard recording.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { SequenceDecision } from '../src/humanoid/types.js';
import { poseMeta } from '../src/humanoid/index.js';
import { leakageExclusion, loadMotionLibrary } from '../src/humanoid/motionlib/library.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const SET = (val('--set') ?? 'eval20') as 'eval20' | 'broad57';
const EXCLUDE = (val('--exclude') ?? 'performer_action') as 'none' | 'take' | 'performer_action';
const only = val('--only')?.split(',');
const SRC = SET === 'eval20' ? 'data/quality/decisions-lively.json' : 'out/blandness/decisions-broad-lively.json';
const OUT = val('--out') ?? (SET === 'eval20' ? `data/quality/decisions-motionlib${EXCLUDE === 'none' ? '' : `-${EXCLUDE}`}.json` : `out/motionlib/decisions-broad-motionlib${EXCLUDE === 'none' ? '' : `-${EXCLUDE}`}.json`);

/** Real reference clip of an entry (the re-run entries of the broad set). */
export function refClipOf(id: string): string {
  if (id.startsWith('rep_wave')) return 'cmu_143_25_waving';
  if (id.startsWith('rep_bye')) return 'bandai_bye_normal';
  return id;
}

async function pool<T>(xs: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < xs.length) await fn(xs[i++]); }));
}

function slim(d: SequenceDecision): SequenceDecision {
  const raw = (d.raw ?? {}) as { escalatedBeats?: number[]; beatSources?: string[]; error?: string; primary?: { raw?: Record<string, unknown> } };
  const pr = raw.primary?.raw ?? {};
  return {
    ...d,
    beats: d.beats.map((b) => ({
      ...b,
      probabilities: Object.fromEntries(Object.entries(b.probabilities ?? {}).map(([q, ps]) => [q, [...ps].sort((x, y) => y.probability - x.probability).slice(0, 3).map((p) => ({ value: p.value, probability: Math.round(p.probability * 1000) / 1000 }))])),
    })),
    raw: {
      escalatedBeats: raw.escalatedBeats ?? [], beatSources: raw.beatSources ?? [], ...(raw.error ? { error: raw.error } : {}),
      primary: { raw: { repair: pr.repair, validation: pr.validation, questionCount: pr.questionCount, motionlib: pr.motionlib } },
    },
  };
}

async function main() {
  // --lib <dir>: another library build (A/B, e.g. out/sources2/lib-v2); default data/motionlib
  const lib = val('--lib') ? loadMotionLibrary(val('--lib')) : loadMotionLibrary();
  if (!lib) throw new Error(`${val('--lib') ?? 'data/motionlib'} is missing: run scripts/motionlib-build.ts`);
  const src = JSON.parse(readFileSync(SRC, 'utf8')) as { entries: Record<string, { prompt: string; decision: SequenceDecision }> };
  const ids = Object.keys(src.entries).filter((id) => !only || only.includes(id));
  const { HumanoidRouter, HumanoidDecisionsProvider, HumanoidLlmProvider, HumanoidRulesProvider, POSE_SLOTS, ScriptWriter, ScriptDirector } = await import('../src/humanoid/direct/index.js');
  const POSES = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
  const prev = existsSync(OUT) && only ? JSON.parse(readFileSync(OUT, 'utf8')) : undefined;
  const entries: Record<string, unknown> = { ...(prev?.entries ?? {}) };
  let cost = 0;
  const t0 = performance.now();
  console.log(`[motionlib] ${SET}: ${ids.length} prompts, exclusion ${EXCLUDE} -> ${OUT}`);
  await pool(ids, 4, async (id) => {
    const e = src.entries[id];
    const ref = refClipOf(id);
    const L = EXCLUDE === 'none' ? lib : lib.withOptions({ exclude: leakageExclusion(ref, EXCLUDE, lib.index) });
    const decisions = new HumanoidDecisionsProvider({ confidenceSlots: POSE_SLOTS, cacheSize: 0, motionlib: L });
    const writer = new ScriptWriter();
    const router = new HumanoidRouter({
      primary: new ScriptDirector({ decisions, writer }),
      escalation: new HumanoidLlmProvider(),
      fallback: new HumanoidRulesProvider(),
      tau: 0.5,
    });
    const plan = { ...e.decision.plan, costUsd: 0 };
    const te = performance.now();
    const d = await router.decide(plan, POSES);
    const ms = performance.now() - te;
    cost += d.costUsd ?? 0;
    const segs = d.beats.map((b) => (b.segment ? `${b.segment.label}/${b.segment.parts}${b.segment.mirror ? '/m' : ''} p=${b.segment.p}` : '-'));
    const ml = (d.raw as { primary?: { raw?: { motionlib?: { rejected?: unknown[] } } } })?.primary?.raw?.motionlib;
    console.log(`  ${id.padEnd(36)} ${segs.join(' | ')}${ml?.rejected?.length ? ` rejected=${ml.rejected.length}` : ''} ${Math.round(ms)} ms $${(d.costUsd ?? 0).toFixed(4)}`);
    entries[id] = { prompt: e.prompt, decision: slim(d), costUsd: d.costUsd ?? 0, stats: { directorMs: Math.round(d.latencyMs), e2eMs: Math.round(ms) } };
  });
  const ordered = Object.fromEntries(Object.keys(src.entries).filter((id) => entries[id]).map((id) => [id, entries[id]]));
  mkdirSync(OUT.replace(/\/[^/]+$/, ''), { recursive: true });
  writeFileSync(OUT, JSON.stringify({ version: 1, recordedAt: new Date().toISOString(), models: { decisions: process.env.DECISIONS_MODEL ?? '(default)', motionlib: `${lib.segments.length} segments`, exclusion: EXCLUDE }, tau: 0.5, costUsd: cost, entries: ordered }, null, 0) + '\n');
  console.log(`[motionlib] wrote ${OUT}: $${cost.toFixed(4)}, ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}

main().catch((e) => { console.error(e); process.exit(1); });
