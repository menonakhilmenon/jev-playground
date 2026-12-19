// Quality scorecard: the humanoid pipeline's generated clips vs real mocap for a fixed prompt set
// (data/quality/eval-set.json). Decisions are cached so engine changes are measured with FIXED decisions.
//
//   npx tsx scripts/quality-scorecard.ts --record-decisions          planner + router once per prompt -> data/quality/decisions.json (~$0.05)
//   npx tsx scripts/quality-scorecard.ts --label <name>              offline scorecard (compileClip + metrics + Tier 1 + 4 side-by-side sheets)
//   npx tsx scripts/quality-scorecard.ts --label <name> --tier2 --pairwise --yes
//                                                                    + Tier 2 (matches_prompt, per-beat) and Tier 3 pairwise vs real (paid)
//   npx tsx scripts/quality-scorecard.ts --redecide [--label <name>] re-run decisions into data/quality/decisions-redecide.json
//                                                                    (and score with them when --label is given)
//   npx tsx scripts/quality-scorecard.ts --compare <labelA> <labelB> diff table of two runs
//
// Other flags: --decisions <file> (default data/quality/decisions.json), --no-sheets, --no-history, --no-cache,
// --reuse-plans (with --redecide: keep the beat plans of data/quality/decisions.json, or with --planner script the
// scripts of data/quality/decisions-script.json; re-run only the director),
// --planner script|phrases (with --redecide/--record-decisions; default phrases): 'script' = ScriptWriter (director's
// script) + ScriptDirector (script-aware Decisions + script repair) -> data/quality/decisions-script.json,
// --script-mask derive|hybrid|ask (script planner's body-part mask, default derive), --script-mode fast|quality (script writer preset, default fast)
// --out <file> (with --redecide: where to write the decisions), --no-personality (script planner: do not ask the
// personality questions), --idle-salt <s> (re-seed the idle layer), --layers-off <layer,...> (ablate personality layers), --strip-personality (score: compile without the recorded personality profile),
// (paid results are cached by generated-clip hash in out/quality/paid-cache.json), --only <id,id>,
// --ease measured (per-class measured easing), --pool-exclude-segments (pose novelty without the prompt's own clip and the source clips of played real-motion segments).
// Outputs: out/quality/<label>.json + .md, out/quality/<label>/<id>.png (real top row, generated bottom row),
// a row appended to docs/quality/history.md. Definitions: docs/quality/README.md.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { BeatDecision, HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import { compileClip, idleSeed, poseMeta, sampleTrace } from '../src/humanoid/index.js';
import { compileWithEdits } from '../src/humanoid/critic/edits.js';
import { compileClipDetailed } from '../src/humanoid/compile.js';
import { HUMANOID_HARD_CHECKS, compareClips, recommendedSampleCount, runHumanoidChecks, runHumanoidTier2 } from '../src/humanoid/judge/index.js';
import { estimateCost } from '../src/judge/pricing.js';
import { clipSeries, inPlace, rootSpread } from '../src/humanoid/quality/series.js';
import {
  clipFeatures, comparePrompt, nearestDistances, poseDescriptors, type ClipFeatures, type PhysicsSummary,
} from '../src/humanoid/quality/metrics.js';
import {
  HISTORY_HEADER, buildScorecard, compareMarkdown, historyRow, promptScore, scorecardMarkdown,
  type EvalItem, type EvalSet, type PairSummary, type PromptRow, type Scorecard, type Tier2Summary,
} from '../src/humanoid/quality/scorecard.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');

const argv = process.argv.slice(2);
const has = (f: string) => argv.includes(f);
const val = (f: string) => {
  const i = argv.indexOf(f);
  return i >= 0 ? argv[i + 1] : undefined;
};

const OUT = 'out/quality';
const DECISIONS_DEFAULT = 'data/quality/decisions.json';
const DECISIONS_REDECIDE = 'data/quality/decisions-redecide.json';
const DECISIONS_SCRIPT = 'data/quality/decisions-script.json';
const PLANNER = (val('--planner') ?? 'phrases') as 'phrases' | 'script';
if (PLANNER !== 'phrases' && PLANNER !== 'script') throw new Error('--planner must be phrases|script');
const HISTORY = 'docs/quality/history.md';
const SHEET_TRAVEL_LIMIT_M = 2.5;
const TAU = 0.5;

interface CatalogEntry { id: string; label: string; style: string; prompt: string; durationMs: number }
/** Per-prompt cost/latency of the recording (script planner adds writer + repair stats). */
interface EntryStats {
  plannerMs: number; directorMs: number; e2eMs: number;
  plannerInputTokens?: number; plannerOutputTokens?: number; decisionsInputTokens?: number; questions?: number;
  repaired?: number[]; repairAccepted?: boolean; escalated?: number[];
}
interface DecisionEntry { prompt: string; decision: SequenceDecision; costUsd: number; stats?: EntryStats }
interface DecisionsFile { version: 1; recordedAt: string; models: Record<string, string>; tau: number; costUsd: number; entries: Record<string, DecisionEntry> }

const readJson = <T>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;
const evalSet = readJson<EvalSet>('data/quality/eval-set.json');
const only = val('--only')?.split(',');
const items: EvalItem[] = evalSet.items.filter((i) => !only || only.includes(i.id));

// ---------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------

function gitShort(): string {
  try {
    const head = readFileSync('.git/HEAD', 'utf8').trim();
    if (!head.startsWith('ref: ')) return head.slice(0, 7);
    const ref = head.slice(5);
    if (existsSync(`.git/${ref}`)) return readFileSync(`.git/${ref}`, 'utf8').trim().slice(0, 7);
    const packed = readFileSync('.git/packed-refs', 'utf8').split('\n').find((l) => l.endsWith(` ${ref}`));
    return packed ? packed.slice(0, 7) : 'unknown';
  } catch {
    return 'unknown';
  }
}

async function pool<T, R>(xs: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, xs.length) }, async () => {
      while (next < xs.length) {
        const i = next++;
        out[i] = await fn(xs[i], i);
      }
    }),
  );
  return out;
}

function ensureMocapClips(ids: string[]) {
  const missing = ids.filter((id) => !existsSync(`out/mocap/clips/${id}.json`));
  if (!missing.length) return;
  console.log(`[quality] ${missing.length} mocap clips missing (e.g. ${missing[0]}); regenerating with scripts/mocap-convert.ts --no-render`);
  const r = spawnSync('npx', ['tsx', 'scripts/mocap-convert.ts', '--no-render'], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('mocap-convert failed; see scripts/mocap-convert.ts (needs out/mocap-raw)');
  const still = ids.filter((id) => !existsSync(`out/mocap/clips/${id}.json`));
  if (still.length) throw new Error(`still missing mocap clips: ${still.join(', ')}`);
}

const loadReal = (id: string): HumanoidClip => ({ ...readJson<HumanoidClip>(`out/mocap/clips/${id}.json`), recorded: true });
const denseTrace = (clip: HumanoidClip) => sampleTrace(clip, recommendedSampleCount(clip));
const hash = (v: unknown) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 16);

function physics(clip: HumanoidClip, decision?: SequenceDecision): PhysicsSummary {
  const res = runHumanoidChecks(clip, denseTrace(clip), decision);
  const fails = res.filter((c) => !c.pass).map((c) => c.name);
  return {
    passRate: res.filter((c) => c.pass).length / res.length,
    hardFails: fails.filter((n) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(n)).length,
    fails,
  };
}

/** Drop the bulky router internals; keep what compileClip and the judge need plus top-3 probabilities. */
function slimDecision(d: SequenceDecision): SequenceDecision {
  const raw = (d.raw ?? {}) as { escalatedBeats?: number[]; beatSources?: string[]; error?: string; primary?: { raw?: { repair?: unknown; validation?: unknown; questionCount?: number } } };
  const pr = raw.primary?.raw;
  const beats: BeatDecision[] = d.beats.map((b) => ({
    ...b,
    probabilities: Object.fromEntries(
      Object.entries(b.probabilities ?? {}).map(([q, ps]) => [q, [...ps].sort((x, y) => y.probability - x.probability).slice(0, 3).map((p) => ({ value: p.value, probability: Math.round(p.probability * 1000) / 1000 }))]),
    ),
  }));
  return {
    ...d,
    beats,
    raw: {
      escalatedBeats: raw.escalatedBeats ?? [],
      beatSources: raw.beatSources ?? [],
      ...(raw.error ? { error: raw.error } : {}),
      ...(pr?.validation ? { validation: pr.validation } : {}),
      ...(pr?.repair ? { repair: pr.repair } : {}),
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Decisions (paid, recorded once)
// ---------------------------------------------------------------------------------------------------------------

async function recordDecisions(outPath: string): Promise<void> {
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not set');
  // Observed (baseline recording, 20 prompts): ~$0.0008 per prompt without escalation, ~$0.004 with; ~40% escalate.
  const est = items.length * 0.0022;
  console.log(`[quality] recording decisions for ${items.length} prompts -> ${outPath} (estimate ~$${est.toFixed(3)})`);
  const { LlmPlanner, HumanoidRouter, HumanoidDecisionsProvider, HumanoidLlmProvider, HumanoidRulesProvider, POSE_SLOTS, ScriptWriter, ScriptDirector } = await import('../src/humanoid/direct/index.js');
  const POSES = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
  const writer = new ScriptWriter();
  const planner = PLANNER === 'script' ? writer : new LlmPlanner();
  const decisions = new HumanoidDecisionsProvider({ confidenceSlots: POSE_SLOTS, cacheSize: 0, scriptMask: (val('--script-mask') ?? 'derive') as 'derive' | 'hybrid' | 'ask', personality: !has('--no-personality') });
  const router = new HumanoidRouter({
    primary: PLANNER === 'script' ? new ScriptDirector({ decisions, writer, log: (m) => console.log(`    ${m}`) }) : decisions,
    escalation: new HumanoidLlmProvider(),
    fallback: new HumanoidRulesProvider(),
    tau: TAU,
  });
  const prev: DecisionsFile | undefined = existsSync(outPath) && only ? readJson<DecisionsFile>(outPath) : undefined;
  // --reuse-plans: take each prompt's beat plan from the default decisions file, so only the director changes.
  // (script planner: the recorded scripts of data/quality/decisions-script.json, so only System 1/0 change)
  const reuseFrom = PLANNER === 'script' ? DECISIONS_SCRIPT : DECISIONS_DEFAULT;
  const reuse = has('--reuse-plans') && existsSync(reuseFrom) ? readJson<DecisionsFile>(reuseFrom) : undefined;
  const entries: Record<string, DecisionEntry> = { ...(prev?.entries ?? {}) };
  const t0 = performance.now();
  await pool(items, 4, async (it) => {
    const recorded = reuse?.entries[it.id]?.decision.plan;
    const te = performance.now();
    let plannerUsage: { inputTokens?: number; outputTokens?: number } = {};
    let plan;
    if (recorded) plan = { ...recorded, costUsd: 0 };
    else if (PLANNER === 'script') {
      // own writer per call so concurrent prompts do not share `last`
      const w = new ScriptWriter({ mode: (val('--script-mode') ?? 'fast') as 'fast' | 'quality' });
      plan = await w.plan(it.prompt);
      plannerUsage = { inputTokens: w.last?.inputTokens, outputTokens: w.last?.outputTokens };
    } else plan = await planner.plan(it.prompt);
    const decision = await router.decide(plan, POSES);
    const e2eMs = performance.now() - te;
    const costUsd = (plan.costUsd ?? 0) + (decision.costUsd ?? 0);
    const r = decision.raw as { escalatedBeats?: number[]; primary?: { inputTokens?: number; raw?: { questionCount?: number; repair?: { requests: { beatIndex: number }[]; accepted: boolean } } } };
    const esc = r?.escalatedBeats ?? [];
    const rep = r?.primary?.raw?.repair;
    const stats: EntryStats = {
      plannerMs: Math.round(plan.latencyMs), directorMs: Math.round(decision.latencyMs), e2eMs: Math.round(e2eMs),
      ...(plannerUsage.inputTokens !== undefined ? { plannerInputTokens: plannerUsage.inputTokens, plannerOutputTokens: plannerUsage.outputTokens } : {}),
      decisionsInputTokens: r?.primary?.inputTokens,
      ...(r?.primary?.raw?.questionCount ? { questions: r.primary.raw.questionCount } : {}),
      ...(rep ? { repaired: rep.requests.map((q) => q.beatIndex), repairAccepted: rep.accepted } : {}),
      escalated: esc,
    };
    entries[it.id] = { prompt: it.prompt, decision: slimDecision(decision), costUsd, stats };
    console.log(`  ${it.id}: ${decision.plan.beats.length} beats [${decision.plan.beats.map((b) => b.phrase).join(' | ')}] escalated=[${esc.join(',')}]${rep ? ` repair=[${rep.requests.map((q) => q.beatIndex).join(',')}]${rep.accepted ? '+' : '-'}` : ''} ${Math.round(e2eMs)} ms $${costUsd.toFixed(4)}`);
  });
  const ordered = Object.fromEntries(evalSet.items.filter((i) => entries[i.id]).map((i) => [i.id, entries[i.id]]));
  const costUsd = Object.values(ordered).reduce((a, e) => a + e.costUsd, 0);
  const file: DecisionsFile = {
    version: 1,
    recordedAt: new Date().toISOString(),
    models: {
      planner: PLANNER === 'script' ? `script:${process.env.SCRIPT_MODEL ?? process.env.LLM_MODEL ?? '(default)'}` : process.env.PLANNER_MODEL ?? process.env.LLM_MODEL ?? '(default)',
      decisions: process.env.DECISIONS_MODEL ?? '(default)',
      escalation: process.env.LLM_MODEL ?? '(default)',
    },
    tau: TAU,
    costUsd,
    entries: ordered,
  };
  mkdirSync('data/quality', { recursive: true });
  writeFileSync(outPath, JSON.stringify(file, null, 1) + '\n');
  console.log(`[quality] wrote ${outPath}: ${Object.keys(ordered).length} prompts, $${costUsd.toFixed(4)}, ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}

// ---------------------------------------------------------------------------------------------------------------
// Paid judge cache
// ---------------------------------------------------------------------------------------------------------------

const CACHE_PATH = `${OUT}/paid-cache.json`;
const useCache = !has('--no-cache');
const cache: Record<string, unknown> = useCache && existsSync(CACHE_PATH) ? readJson(CACHE_PATH) : {};
const saveCache = () => useCache && writeFileSync(CACHE_PATH, JSON.stringify(cache));

// ---------------------------------------------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------------------------------------------

async function score(label: string, decisionsPath: string): Promise<Scorecard> {
  // --layers-off a,b: switch personality layers off (ablation; see src/humanoid/personality/apply.ts)
  if (val('--layers-off')) {
    const { PERSONALITY_LAYERS } = await import('../src/humanoid/personality/apply.js');
    for (const l of val('--layers-off')!.split(',')) {
      if (!(l in PERSONALITY_LAYERS)) throw new Error(`unknown layer ${l}`);
      (PERSONALITY_LAYERS as Record<string, boolean>)[l] = false;
    }
  }
  const t0 = performance.now();
  const wantT2 = has('--tier2');
  const wantPw = has('--pairwise');
  const sheets = !has('--no-sheets');
  if (!existsSync(decisionsPath)) throw new Error(`${decisionsPath} not found: run with --record-decisions first`);
  const dfile = readJson<DecisionsFile>(decisionsPath);
  const missing = items.filter((i) => !dfile.entries[i.id]);
  if (missing.length) throw new Error(`${decisionsPath} has no decision for ${missing.map((m) => m.id).join(', ')}`);
  if ((wantT2 || wantPw) && !process.env.OPENAI_API_KEY) throw new Error('--tier2/--pairwise need OPENAI_API_KEY');

  const catalog = readJson<CatalogEntry[]>('data/mocap/catalog.json');
  ensureMocapClips([...catalog.map((c) => c.id)]);

  // estimate paid work first
  if (wantT2 || wantPw) {
    const t2 = wantT2 ? items.length * estimateCost(process.env.DECISIONS_MODEL ?? 'gpt-6-luna', 2000, 0) : 0;
    const pw = wantPw ? items.length * 2 * estimateCost(process.env.JUDGE_MODEL ?? 'gpt-5.5', 4500, 350) : 0;
    console.log(`[estimate] tier2 ${wantT2 ? items.length : 0} calls ~$${t2.toFixed(3)} · pairwise ${wantPw ? items.length : 0} x 2 orders ~$${pw.toFixed(3)} · total ~$${(t2 + pw).toFixed(3)} (cache hits are free)`);
    if (!has('--yes')) {
      console.log('  dry run: add --yes to spend');
      process.exit(0);
    }
  }

  // reference pose pool: every catalog clip at 10 fps
  const tPool = performance.now();
  const poolById = new Map<string, Float64Array[]>();
  const featById = new Map<string, ClipFeatures>();
  for (const c of catalog) {
    const s = clipSeries(loadReal(c.id));
    poolById.set(c.id, poseDescriptors(s));
    if (evalSet.items.some((i) => i.id === c.id || i.sibling === c.id)) featById.set(c.id, clipFeatures(s));
  }
  const fullPool = [...poolById.values()].flat();
  console.log(`[quality] pose pool: ${fullPool.length} frames from ${catalog.length} clips (${Math.round(performance.now() - tPool)} ms)`);

  // compile + offline metrics
  const gens = new Map<string, { clip: HumanoidClip; decision: SequenceDecision }>();
  const rows: PromptRow[] = [];
  for (const it of items) {
    const decision = dfile.entries[it.id].decision;
    // --strip-personality: compile without the decision's personality profile (A/B: System 1 re-roll vs System 0 styling)
    // decisions refined by the actor-critic loop carry clip ops (docs/critic.md): replay them
    // --ease measured: per-class measured easing (src/humanoid/ease.ts; docs/motionlib.md)
    const copts = val('--ease') ? { ease: val('--ease') as 'measured' | 'generic' } : {};
    const clip = (decision as { critic?: { clipOps?: unknown[] } }).critic?.clipOps?.length ? compileWithEdits(decision, [], copts) : compileClipDetailed(has('--strip-personality') ? { ...decision, personality: undefined } : decision, copts).clip;
    // --idle-salt <s>: re-seed the idle layer from the PROMPT id + salt (scripts/scorecard-seeds.ts). Keys are unchanged;
    // variants of the same prompt then share the idle noise (common random numbers), so their differences are not
    // swamped by it (the default seed hashes the clip id: any change re-rolls the idle noise, +-0.07 per prompt).
    const salt = val('--idle-salt');
    const idleSpec = (clip as { idle?: { seed: number } }).idle;
    if (salt && idleSpec) idleSpec.seed = idleSeed(`${it.id}:${salt}`);
    gens.set(it.id, { clip, decision });
    const real: HumanoidClip = { ...loadReal(it.id), prompt: it.prompt };
    const gs = clipSeries(clip);
    const gf = clipFeatures(gs);
    const rf = featById.get(it.id)!;
    const realPhys = physics(real);
    // --pool-exclude-segments (real-motion retrieval, docs/motionlib.md): leakage-free pose novelty, the pool drops the
    // prompt's own real clip and every catalog clip a played segment came from
    const segSrc = has('--pool-exclude-segments') ? new Set([it.id, ...decision.beats.flatMap((b) => (b.segment ? [b.segment.clip] : []))]) : null;
    const genPool = segSrc ? [...poolById.entries()].filter(([id]) => !segSrc.has(id)).flatMap(([, d]) => d) : fullPool;
    const m = comparePrompt(gf, rf, { genNearest: nearestDistances(poseDescriptors(gs), genPool) }, { gen: physics(clip, decision), real: realPhys });
    const sc = promptScore(m);
    let sibling: PromptRow['sibling'];
    if (it.sibling) {
      // leave-one-out: the sibling's own frames are excluded from the pool
      const sf = featById.get(it.sibling)!;
      const loo = [...poolById.entries()].filter(([id]) => id !== it.sibling).flatMap(([, d]) => d);
      const sm = comparePrompt(sf, rf, { genNearest: nearestDistances(poolById.get(it.sibling)!, loo) }, { gen: physics(loadReal(it.sibling)), real: realPhys });
      const ss = promptScore(sm);
      sibling = { id: it.sibling, headline: ss.headline, components: ss.components };
    }
    const raw = (decision.raw ?? {}) as { escalatedBeats?: number[] };
    rows.push({
      id: it.id,
      prompt: it.prompt,
      label: it.label,
      beats: decision.plan.beats.map((b) => b.phrase),
      escalatedBeats: raw.escalatedBeats ?? [],
      genDurationMs: clip.durationMs,
      metrics: m,
      components: sc.components,
      headline: sc.headline,
      sibling,
    });
  }
  console.log(`[quality] offline metrics for ${rows.length} prompts in ${Math.round(performance.now() - t0)} ms`);

  // rendering (sheets for eyeballing; untitled 3D sheets for the paid judges)
  let cost = 0;
  const sheetItems = items.filter((i) => i.sheet);
  const needCapturer = (sheets && sheetItems.length) || wantT2 || wantPw;
  if (needCapturer) {
    const { createCapturer } = await import('../src/humanoid/capture.js');
    const cap = await createCapturer();
    try {
      const shown = (c: HumanoidClip) => (rootSpread(c) > SHEET_TRAVEL_LIMIT_M ? inPlace(c) : c);
      if (sheets) {
        mkdirSync(`${OUT}/${label}`, { recursive: true });
        for (const it of sheetItems) {
          const png = await sideBySide(cap, { ...loadReal(it.id), prompt: it.prompt }, gens.get(it.id)!.clip, it, shown);
          writeFileSync(`${OUT}/${label}/${it.id}.png`, png);
        }
        console.log(`[quality] side-by-side sheets -> ${OUT}/${label}/`);
      }
      if (wantT2 || wantPw) {
        mkdirSync(`${OUT}/sheets/real`, { recursive: true });
        mkdirSync(`${OUT}/${label}/judge-sheets`, { recursive: true });
        // Untitled sheets: the default title prints the prompt and clip id into the image (leaks matches_prompt).
        const untitled = async (c: HumanoidClip, path: string, reuse: boolean) => {
          if (reuse && existsSync(path)) return readFileSync(path);
          const png = await cap.contactSheet(shown(c), { title: false });
          writeFileSync(path, png);
          return png;
        };
        const sheetsById = new Map<string, { gen: Buffer; real?: Buffer }>();
        for (const it of items) {
          const g = gens.get(it.id)!;
          sheetsById.set(it.id, {
            gen: await untitled(g.clip, `${OUT}/${label}/judge-sheets/${it.id}.png`, false),
            real: wantPw ? await untitled({ ...loadReal(it.id), prompt: it.prompt }, `${OUT}/sheets/real/${it.id}.png`, true) : undefined,
          });
        }
        await pool(items, 4, async (it) => {
          const row = rows.find((r) => r.id === it.id)!;
          const g = gens.get(it.id)!;
          const sh = sheetsById.get(it.id)!;
          // the liveliness layer acts at sample time (stance, gaze): its schedule is part of what the judge sees
          const lv = (g.clip as { lively?: unknown }).lively;
          const clipKey = hash({ keys: g.clip.keys, lagMs: (g.clip as { lagMs?: unknown }).lagMs, prompt: it.prompt, beats: g.decision.plan.beats, ...(lv ? { lively: lv } : {}) });
          if (wantT2) {
            const k = `t2:${clipKey}`;
            let t2 = cache[k] as Tier2Summary | undefined;
            if (!t2) {
              const r = await withRetry(() => runHumanoidTier2({ prompt: it.prompt, beats: g.decision.plan.beats }, sh.gen), `tier2 ${it.id}`);
              if (r) {
                const pb = r.perBeat.filter((x): x is number => typeof x === 'number');
                t2 = {
                  matchesPrompt: r.results.find((x) => x.name === 'matches_prompt')?.probability,
                  beatAdherence: pb.length ? pb.reduce((a, b) => a + b, 0) / pb.length : undefined,
                  perBeat: r.perBeat,
                  costUsd: r.costUsd ?? 0,
                };
                cost += t2.costUsd;
                cache[k] = t2;
              }
            }
            row.tier2 = t2;
          }
          if (wantPw) {
            const k = `pw:${clipKey}:${it.id}`;
            let pw = cache[k] as PairSummary | undefined;
            if (!pw) {
              const real = { ...loadReal(it.id), prompt: it.prompt };
              // Motion only: no decisions (they would reveal which clip is generated), same prompt, 3D sheets.
              const r = await withRetry(
                () => compareClips({ clip: real, trace: denseTrace(real), sheetPng: sh.real }, { clip: { ...g.clip, prompt: it.prompt }, trace: denseTrace(g.clip), sheetPng: sh.gen }),
                `pairwise ${it.id}`,
              );
              if (r) {
                const name = (o: string) => (o === 'A' ? 'real' : o === 'B' ? 'generated' : 'tie') as PairSummary['winner'];
                pw = { winner: name(r.winner), orders: r.orders.map(name), reasons: r.reasons, costUsd: r.costUsd };
                cost += pw.costUsd;
                cache[k] = pw;
              }
            }
            row.pairwise = pw;
          }
          saveCache();
          console.log(`  judged ${it.id}${row.tier2 ? ` match=${row.tier2.matchesPrompt?.toFixed(2)}` : ''}${row.pairwise ? ` pairwise=${row.pairwise.winner}` : ''}`);
        });
      }
    } finally {
      await cap.close();
    }
  }

  const flags = ['--tier2', '--pairwise', '--no-sheets', '--only'].filter(has);
  return buildScorecard({
    label,
    date: new Date().toISOString(),
    git: gitShort(),
    decisionsFile: decisionsPath,
    flags,
    runtimeMs: performance.now() - t0,
    costUsd: cost,
    prompts: rows,
  });
}

async function withRetry<T>(fn: () => Promise<T>, what: string, tries = 3): Promise<T | undefined> {
  for (let a = 1; ; a++) {
    try {
      return await fn();
    } catch (e) {
      if (a >= tries) {
        console.warn(`  ${what} failed: ${(e as Error).message.split('\n')[0]}`);
        return undefined;
      }
    }
  }
}

type Cap = Awaited<ReturnType<typeof import('../src/humanoid/capture.js').createCapturer>>;

/** Real clip frames on the top row, generated on the bottom row, 6 evenly spaced fractions of each clip. */
async function sideBySide(cap: Cap, real: HumanoidClip, gen: HumanoidClip, it: EvalItem, shown: (c: HumanoidClip) => HumanoidClip): Promise<Buffer> {
  const sharp = (await import('sharp')).default;
  const N = 6, tw = 280, th = 336, gap = 6, header = 34, rowLabel = 26;
  const times = (c: HumanoidClip) => Array.from({ length: N }, (_, i) => Math.round((c.durationMs * i) / (N - 1)));
  const rows: Array<{ title: string; clip: HumanoidClip }> = [
    { title: `REAL ${it.id} · ${real.durationMs} ms`, clip: real },
    { title: `GENERATED · ${gen.durationMs} ms`, clip: gen },
  ];
  const W = N * tw + (N + 1) * gap;
  const H = header + rows.length * (rowLabel + th + gap) + gap;
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const text = (s: string, w: number, h: number, size: number, weight = 400) =>
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><text x="8" y="${h - 8}" font-family="Helvetica, Arial, sans-serif" font-size="${size}" font-weight="${weight}" fill="#2b241e">${esc(s)}</text></svg>`);
  const comps: { input: Buffer; left: number; top: number }[] = [{ input: text(`"${it.prompt}"`, W, header, 18, 600), left: 0, top: 0 }];
  for (let r = 0; r < rows.length; r++) {
    const c = rows[r].clip;
    const ts = times(c);
    const tiles = await cap.frames(shown(c), ts, { view: 'front34', width: tw, height: th });
    const top = header + r * (rowLabel + th + gap);
    comps.push({ input: text(rows[r].title, W, rowLabel, 14, 600), left: 0, top });
    tiles.forEach((buf, i) => {
      const left = gap + i * (tw + gap);
      comps.push({ input: buf, left, top: top + rowLabel });
      comps.push({ input: text(`t=${ts[i]}ms`, 120, 24, 12), left, top: top + rowLabel });
    });
  }
  return sharp({ create: { width: W, height: H, channels: 3, background: '#f4f1ec' } }).composite(comps).png().toBuffer();
}

function appendHistory(s: Scorecard) {
  mkdirSync('docs/quality', { recursive: true });
  if (!existsSync(HISTORY)) {
    writeFileSync(
      HISTORY,
      [
        '# Humanoid quality history',
        '',
        'One row per scorecard run (scripts/quality-scorecard.ts). Realism score: 1 = indistinguishable from the real clip on every',
        'sub-metric; "ceiling" = what a different real take of the same action scores. g/r = generated/real.',
        'Definitions: docs/quality/README.md. Full reports: out/quality/<label>.md (not committed).',
        '',
        ...HISTORY_HEADER,
        '',
      ].join('\n'),
    );
  }
  appendFileSync(HISTORY, historyRow(s) + '\n');
}

// ---------------------------------------------------------------------------------------------------------------

async function main() {
  if (has('--compare')) {
    const i = argv.indexOf('--compare');
    const [a, b] = [argv[i + 1], argv[i + 2]];
    if (!a || !b) throw new Error('usage: --compare <labelA> <labelB>');
    const md = compareMarkdown(readJson<Scorecard>(`${OUT}/${a}.json`), readJson<Scorecard>(`${OUT}/${b}.json`));
    mkdirSync(OUT, { recursive: true });
    writeFileSync(`${OUT}/compare-${a}-vs-${b}.md`, md);
    console.log(md);
    return;
  }
  mkdirSync(OUT, { recursive: true });
  let decisionsPath = val('--decisions') ?? DECISIONS_DEFAULT;
  if (has('--record-decisions')) {
    await recordDecisions(DECISIONS_DEFAULT);
    if (!val('--label')) return;
  }
  if (has('--redecide')) {
    const out = val('--out') ?? (PLANNER === 'script' ? DECISIONS_SCRIPT : DECISIONS_REDECIDE);
    await recordDecisions(out);
    decisionsPath = out;
    if (!val('--label')) return;
  }
  const label = val('--label');
  if (!label || !/^[\w.-]+$/.test(label)) throw new Error('--label <name> is required (letters, digits, . _ -)');
  const s = await score(label, decisionsPath);
  writeFileSync(`${OUT}/${label}.json`, JSON.stringify(s, null, 1));
  writeFileSync(`${OUT}/${label}.md`, scorecardMarkdown(s));
  if (!has('--no-history') && !only) appendHistory(s);
  console.log(`\n[quality] ${label}: realism ${s.headline.toFixed(3)} (sibling ceiling ${s.siblingCeiling.toFixed(3)}), ${(s.runtimeMs / 1000).toFixed(1)} s, $${s.costUsd.toFixed(3)}`);
  console.log(`  ${OUT}/${label}.md · ${OUT}/${label}.json${has('--no-history') || only ? '' : ` · ${HISTORY}`}`);
  console.log(historyRow(s));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
