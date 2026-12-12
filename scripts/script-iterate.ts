// Director's-script iteration harness (docs/script-iterations.md). One "round" = one ScriptWriter variant run over a
// fixed, diverse prompt set and measured three ways:
//   (a) an LLM animator critic (gpt-5.5, its own system prompt, strict 1-5 rubric) on each SCRIPT;
//   (b) structural metrics of the scripts and of System 1's staging (beats, directed parts, distinct poses, gaze /
//       weight-shift / anticipation use, timing variety, repair and escalation rates, latency);
//   (c) downstream quality of the rendered clips: Tier 1 (hard fails), Tier 2 (matches_prompt, per-beat adherence),
//       Tier 3 rubric, realism scorecard on the eval20 subset (scripts/scorecard-seeds.ts, 4 idle seeds), and a
//       pairwise VLM preference vs another round (both presentation orders; inconsistent verdicts = tie).
// Every paid judge result is cached in out/script-iter/cache.json by a hash of the script / clip, so re-runs are free.
//
//   npx tsx scripts/script-iterate.ts round <name> [--variant k=v,k=v] [--mode fast|quality] [--prev <round>] [--only id,id]
//       write + decide (paid: writer + Decisions), then critic, judges, realism and pairwise vs --prev; writes
//       out/script-iter/<name>/{decisions,critic,judges,summary}.json
//   npx tsx scripts/script-iterate.ts score <name> [--prev <round>]     re-score an existing round (no new scripts)
//   npx tsx scripts/script-iterate.ts pairwise <a> <b>                  pairwise only (b = candidate, a = reference)
//   npx tsx scripts/script-iterate.ts table <round> <round> ...         markdown table of round summaries
//   npx tsx scripts/script-iterate.ts show <round> <id>                 print one script + its staging
//   npx tsx scripts/script-iterate.ts sheet <id> <round> ...            path of the clip's 4x4 contact sheet per round (renders if missing)
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { AnimationScript, BeatDecision, BodyPart, HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import { BODY_PARTS } from '../src/humanoid/types.js';
import { compileClip, poseMeta, sampleTrace } from '../src/humanoid/index.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks, runHumanoidTier2 } from '../src/humanoid/judge/index.js';
import { runHumanoidTier3 } from '../src/humanoid/judge/tier3.js';
import { callVision } from '../src/judge/tier3.js';
import { estimateCost } from '../src/judge/pricing.js';
import { inPlace, rootSpread } from '../src/humanoid/quality/series.js';
import type { Capturer } from '../src/humanoid/capture.js';
import { callResponsesJson } from '../src/humanoid/direct/responses.js';
import { formatScript, isHoldDirection, poseVocabulary, type ScriptMode, type ScriptVariant } from '../src/humanoid/direct/script.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const cmd = argv[0];
const has = (f: string) => argv.includes(f);
const val = (f: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);
const OUT = 'out/script-iter';
mkdirSync(`${OUT}/sheets`, { recursive: true });

// ---------------- prompt set ----------------
interface Item { id: string; prompt: string; group: 'eval' | 'multi' | 'subtext' | 'persona' | 'loco' | 'interact' }
const evalSet = JSON.parse(readFileSync('data/quality/eval-set.json', 'utf8')) as { items: { id: string; prompt: string }[] };
export const ITEMS: Item[] = [
  ...evalSet.items.map((i) => ({ id: i.id, prompt: i.prompt, group: 'eval' as const })),
  { id: 'x_spot_friend', prompt: 'Looks around, spots a friend, and waves them over', group: 'multi' },
  { id: 'x_cheer_bow', prompt: 'Jumps and cheers, then takes a bow', group: 'multi' },
  { id: 'x_pick_inspect', prompt: 'Picks something up from the floor and inspects it', group: 'multi' },
  { id: 'x_not_hurt', prompt: 'Pretends not to be hurt', group: 'subtext' },
  { id: 'x_nervous_wait', prompt: 'Nervously waits for news', group: 'subtext' },
  { id: 'x_sudden_noise', prompt: 'Hears a sudden noise and freezes', group: 'subtext' },
  { id: 'x_disappointed', prompt: 'Sighs, disappointed', group: 'subtext' },
  { id: 'x_cocky_athlete', prompt: 'A cocky athlete walks in and waves', group: 'persona' },
  { id: 'x_shy_kid', prompt: 'A shy kid says hello', group: 'persona' },
  { id: 'x_grumpy_no', prompt: 'A grumpy old man shakes his head no', group: 'persona' },
  { id: 'x_turn_walk_away', prompt: 'Turns around and walks away', group: 'loco' },
  { id: 'x_walk_point', prompt: 'Walks over and points at something on the wall', group: 'loco' },
  { id: 'x_knock_wait', prompt: 'Knocks on a door and waits', group: 'interact' },
  { id: 'x_hand_gift', prompt: 'Hands a gift to someone', group: 'interact' },
  { id: 'x_get_attention', prompt: "Tries to get a friend's attention across the room", group: 'interact' },
];
const only = val('--only')?.split(',');
const items = ITEMS.filter((i) => !only || only.includes(i.id));

// ---------------- io / cache ----------------
type Entry = { prompt: string; decision: SequenceDecision; costUsd: number; stats: Record<string, unknown> };
interface RoundFile { version: 1; round: string; variant: ScriptVariant; mode: ScriptMode; recordedAt: string; entries: Record<string, Entry> }
const readJson = <T>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;
const roundDir = (r: string) => `${OUT}/${r}`;
const decisionsPath = (r: string) => `${roundDir(r)}/decisions.json`;
const CACHE_PATH = `${OUT}/cache.json`;
const cache: Record<string, any> = existsSync(CACHE_PATH) ? readJson(CACHE_PATH) : {};
let dirty = 0;
// merge on save: several rounds may run at once (each only adds keys)
const saveCache = () => { if (dirty) { const disk = existsSync(CACHE_PATH) ? readJson<Record<string, unknown>>(CACHE_PATH) : {}; writeFileSync(CACHE_PATH, JSON.stringify({ ...disk, ...cache })); dirty = 0; } };
const put = (k: string, v: unknown) => { cache[k] = v; dirty++; };
const hash = (...v: unknown[]) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 20);
let spent = 0;

async function pool<T, R>(xs: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (next < xs.length) { const i = next++; out[i] = await fn(xs[i], i); } }));
  return out;
}
async function retry<T>(fn: () => Promise<T>, what: string, tries = 4): Promise<T | undefined> {
  for (let a = 1; ; a++) {
    try { return await fn(); } catch (e) {
      if (a >= tries) { console.warn(`  ${what} failed: ${(e as Error).message.split('\n')[0].slice(0, 200)}`); return undefined; }
      await new Promise((r) => setTimeout(r, 2000 * a));
    }
  }
}
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))] : NaN; };

function parseVariant(spec?: string): Partial<ScriptVariant> {
  if (!spec) return {};
  const out: Record<string, unknown> = {};
  for (const kv of spec.split(',')) {
    const [k, v] = kv.split('=');
    out[k] = v === 'true' ? true : v === 'false' ? false : /^\d+(\.\d+)?$/.test(v) ? Number(v) : v;
  }
  return out as Partial<ScriptVariant>;
}

/** Drop bulky router internals (like quality-scorecard.ts slimDecision). */
function slim(d: SequenceDecision): SequenceDecision {
  const raw = (d.raw ?? {}) as { escalatedBeats?: number[]; beatSources?: string[]; error?: string; primary?: { raw?: { repair?: unknown; validation?: unknown; questionCount?: number } } };
  const pr = raw.primary?.raw;
  const beats: BeatDecision[] = d.beats.map((b) => ({
    ...b,
    probabilities: Object.fromEntries(Object.entries(b.probabilities ?? {}).map(([q, ps]) => [q, [...ps].sort((x, y) => y.probability - x.probability).slice(0, 3).map((p) => ({ value: p.value, probability: Math.round(p.probability * 1000) / 1000 }))])),
  }));
  return { ...d, beats, raw: { escalatedBeats: raw.escalatedBeats ?? [], beatSources: raw.beatSources ?? [], ...(raw.error ? { error: raw.error } : {}), ...(pr?.validation ? { validation: pr.validation } : {}), ...(pr?.repair ? { repair: pr.repair } : {}), ...(pr?.questionCount ? { questionCount: pr.questionCount } : {}) } };
}

// ---------------- 1. write + decide ----------------
async function record(round: string): Promise<RoundFile> {
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY not set');
  const { HumanoidRouter, HumanoidDecisionsProvider, HumanoidLlmProvider, HumanoidRulesProvider, POSE_SLOTS, ScriptWriter, ScriptDirector } = await import('../src/humanoid/direct/index.js');
  const POSES = poseMeta().map(({ name, part, description }) => ({ name, part, description }));
  const mode = (val('--mode') ?? 'fast') as ScriptMode;
  const variant = parseVariant(val('--variant'));
  const probe = new ScriptWriter({ mode, variant });
  const prev: RoundFile | undefined = existsSync(decisionsPath(round)) ? readJson(decisionsPath(round)) : undefined;
  const entries: Record<string, Entry> = { ...(prev?.entries ?? {}) };
  const todo = items.filter((i) => !entries[i.id] || has('--force'));
  console.log(`[iter] ${round}: mode ${mode}, variant ${JSON.stringify(probe.variant)}; ${todo.length} prompts to write`);
  await pool(todo, Number(val('--par') ?? 6), async (it) => {
    const writer = new ScriptWriter({ mode, variant });
    const t0 = performance.now();
    const plan = await retry(() => writer.plan(it.prompt), `writer ${it.id}`);
    if (!plan) return;
    const writerMs = performance.now() - t0;
    const decisions = new HumanoidDecisionsProvider({ confidenceSlots: POSE_SLOTS, cacheSize: 0 });
    const router = new HumanoidRouter({ primary: new ScriptDirector({ decisions, writer }), escalation: new HumanoidLlmProvider(), fallback: new HumanoidRulesProvider(), tau: 0.5 });
    const d = await retry(() => router.decide(plan, POSES), `decide ${it.id}`);
    if (!d) return;
    const e2eMs = performance.now() - t0;
    const costUsd = (plan.costUsd ?? 0) + (d.costUsd ?? 0);
    spent += costUsd;
    const r = d.raw as { escalatedBeats?: number[]; primary?: { inputTokens?: number; raw?: { questionCount?: number; repair?: { requests: { beatIndex: number }[]; accepted: boolean } } } };
    const rep = r?.primary?.raw?.repair;
    entries[it.id] = {
      prompt: it.prompt, decision: slim(d), costUsd,
      stats: {
        writerMs: Math.round(writerMs), writerCalls: writer.lastCalls ?? 1, directorMs: Math.round(d.latencyMs), e2eMs: Math.round(e2eMs),
        writerInputTokens: writer.last?.inputTokens, writerOutputTokens: writer.last?.outputTokens, writerReasoningTokens: writer.last?.reasoningTokens,
        questions: r?.primary?.raw?.questionCount, escalated: r?.escalatedBeats ?? [],
        ...(rep ? { repaired: rep.requests.map((q) => q.beatIndex), repairAccepted: rep.accepted } : {}),
      },
    };
    console.log(`  ${it.id}: ${d.plan.beats.length} beats, writer ${Math.round(writerMs)} ms, e2e ${Math.round(e2eMs)} ms${rep ? ` repair ${rep.accepted ? '+' : '-'}` : ''}`);
  });
  const ordered = Object.fromEntries(ITEMS.filter((i) => entries[i.id]).map((i) => [i.id, entries[i.id]]));
  const file: RoundFile = { version: 1, round, variant: probe.variant, mode, recordedAt: new Date().toISOString(), entries: ordered };
  mkdirSync(roundDir(round), { recursive: true });
  writeFileSync(decisionsPath(round), JSON.stringify(file, null, 1) + '\n');
  console.log(`[iter] wrote ${decisionsPath(round)} (${Object.keys(ordered).length} prompts), spent $${spent.toFixed(3)}`);
  return file;
}

// ---------------- 2a. critic ----------------
const CRITIC_KEYS = ['specificity', 'acting', 'principles', 'character', 'structure', 'stageability', 'fidelity'] as const;
type CriticKey = (typeof CRITIC_KEYS)[number];
const CRITIC_RUBRIC: Record<CriticKey, string> = {
  specificity: '1 = generic directions ("raise the hand and wave"), most parts just hold; 3 = concrete for the main action only; 5 = every involved part has a precise, visualisable direction (height, side, size, path), supporting parts have purposeful business.',
  acting: '1 = the bare action, no inner life; 3 = an emotion is named and shows in posture; 5 = clear subtext and thought process: looks/reactions before and after the action, the body reveals what the character feels (including what they hide).',
  principles: '1 = none; 3 = some anticipation or follow-through; 5 = anticipation, follow-through and overlap, arcs, staging of a clear silhouette, and varied timing (fast/slow contrast, holds where they help).',
  character: '1 = generic mannequin; 3 = a character is named but the directions are the same as anyone\'s; 5 = a specific person whose posture, tempo, gesture size and mannerisms stay consistent and readable in every beat.',
  structure: '1 = one undifferentiated move; 3 = a clear main action; 5 = a performance arc: setup/look or anticipation -> action -> reaction or settle, every beat earns its place and none is padding.',
  stageability: '1 = asks for things a faceless mannequin with this pose vocabulary cannot show (fingers, faces, props, contact); 3 = mostly stageable with some unrenderable detail; 5 = every direction maps cleanly to the available body poses and moves.',
  fidelity: '1 = misses or changes the prompt; 3 = does the prompt but adds distracting or contradicting actions, or drops a detail (hand, count, manner); 5 = performs exactly the prompt with all its details, embellishments only serve it.',
};
const CRITIC_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    ...Object.fromEntries(CRITIC_KEYS.map((k) => [k, { type: 'integer', description: CRITIC_RUBRIC[k] }])),
    weakest: { type: 'string', description: 'The single biggest weakness of this script, one sentence.' },
    suggestions: { type: 'array', items: { type: 'string' }, description: '2-4 concrete changes that would most improve the performance.' },
  },
  required: [...CRITIC_KEYS, 'weakest', 'suggestions'],
};
const CRITIC_SYSTEM = [
  'You are a senior animation supervisor at a feature-animation studio reviewing acting scripts written by a junior director for a',
  'procedural humanoid animation engine. The character is a faceless wooden mannequin (no fingers, no face, no props) on a flat floor.',
  'The engine stages each beat by choosing ONE pose per body part (head, spine, each arm, legs) from a fixed vocabulary, plus a whole-body',
  'move (stay, walk N steps, side-step, step back, turn 45/90/180, hop), with the timing in seconds the script gives. Parts marked "hold" keep',
  'their previous pose. Grade strictly against the rubric (1-5 integers; 5 is rare and means feature-quality acting direction). Judge the',
  'script as written, not the engine. The available poses are:',
  poseVocabulary(),
].join('\n');

async function critic(round: string, f: RoundFile) {
  const ids = Object.keys(f.entries);
  const out: Record<string, Record<string, unknown>> = {};
  await pool(ids, 6, async (id) => {
    const e = f.entries[id];
    const script = e.decision.plan.script as AnimationScript | undefined;
    if (!script) return;
    const key = hash('critic-v1', e.prompt, script.character, script.beats);
    if (!cache[key]) {
      const r = await retry(() => callResponsesJson<Record<string, unknown>>({ developer: CRITIC_SYSTEM, user: `Prompt: ${JSON.stringify(e.prompt)}\n\nScript:\n${formatScript(script)}`, schemaName: 'script_critique', schema: CRITIC_SCHEMA }, { reasoningEffort: 'low', timeoutMs: 120_000 }, 'CRITIC_MODEL'), `critic ${id}`);
      if (!r) return;
      spent += r.costUsd;
      put(key, r.parsed);
    }
    out[id] = cache[key];
  });
  saveCache();
  writeFileSync(`${roundDir(round)}/critic.json`, JSON.stringify(out, null, 1));
  const scores = Object.fromEntries(CRITIC_KEYS.map((k) => [k, mean(Object.values(out).map((x) => Number(x[k])).filter(Number.isFinite))]));
  return { ...scores, mean: mean(Object.values(scores)) } as Record<string, number>;
}

// ---------------- 2b. structural metrics ----------------
function structural(f: RoundFile) {
  const es = Object.values(f.entries);
  const scripts = es.map((e) => e.decision.plan.script).filter((s): s is AnimationScript => !!s);
  const beats = scripts.flatMap((s) => s.beats);
  const directed = beats.flatMap((b) => BODY_PARTS.map((p) => !isHoldDirection(b.body[p])));
  const poses = new Set<string>();
  const perPrompt: number[] = [];
  for (const e of es) {
    const s = new Set<string>();
    for (const b of e.decision.beats) for (const p of BODY_PARTS) {
      if (b.active?.[p] === false) continue;
      const part = p === 'left_arm' || p === 'right_arm' ? 'arm' : p;
      const v = `${part}:${b.poses[p]}`;
      if (/:(neutral|upright|rest|stand)$/.test(v)) continue;
      poses.add(v); s.add(v);
    }
    for (const b of e.decision.beats) if (b.root !== 'stay') { poses.add(`root:${b.root}`); s.add(`root:${b.root}`); }
    perPrompt.push(s.size);
  }
  const cv = (xs: number[]) => (xs.length > 1 && mean(xs) > 0 ? Math.sqrt(mean(xs.map((x) => (x - mean(xs)) ** 2))) / mean(xs) : NaN);
  const timingCv = mean(scripts.filter((s) => s.beats.length > 1).map((s) => cv(s.beats.map((b) => b.endS - b.startS))).filter(Number.isFinite));
  // hold-length CV within a script (multi-beat scripts; blandness diagnosis: real clips 0.44, generated 0.17)
  const holdCv = mean(scripts.filter((s) => s.beats.length > 1).map((s) => cv(s.beats.map((b) => b.holdS))).filter(Number.isFinite));
  const oneBeat = mean(scripts.map((s) => (s.beats.length === 1 ? 1 : 0)));
  const gazeShifts = mean(scripts.map((s) => new Set(s.beats.map((b) => b.gaze.toLowerCase())).size));
  const headActive = mean(beats.map((b) => (isHoldDirection(b.body.head) ? 0 : 1)));
  const ws = mean(beats.map((b) => (/^\s*(none|n\/a|-)?\s*$/i.test(b.weightShift) ? 0 : 1)));
  const ant = mean(beats.map((b) => (b.anticipation === 'none' ? 0 : 1)));
  const sec = mean(beats.map((b) => (/^\s*(none|n\/a|-)?\s*$/i.test(b.secondary) ? 0 : 1)));
  const st = es.map((e) => e.stats);
  const num = (k: string) => st.map((s) => Number(s[k])).filter(Number.isFinite);
  const clips = es.map((e) => compileClip(e.decision));
  const extra = (scripts[0] && 'beats' in scripts[0]) ? fieldUsage(scripts) : {};
  return {
    n: es.length,
    beatsMean: mean(scripts.map((s) => s.beats.length)),
    directedFrac: mean(directed.map((x) => (x ? 1 : 0))),
    distinctPoses: poses.size,
    posesPerPrompt: mean(perPrompt),
    oneBeat, holdCv,
    headActive, gazeValuesPerPrompt: gazeShifts, weightShift: ws, anticipation: ant, secondary: sec, timingCv,
    durationS: mean(clips.map((c) => c.durationMs / 1000)),
    repairRate: mean(st.map((s) => (Array.isArray(s.repaired) ? 1 : 0))),
    repairAccepted: mean(st.filter((s) => Array.isArray(s.repaired)).map((s) => (s.repairAccepted ? 1 : 0))),
    escalationRate: mean(es.map((e) => ((e.stats.escalated as number[] | undefined)?.length ? 1 : 0))),
    writerP50: pct(num('writerMs'), 50) / 1000, writerP95: pct(num('writerMs'), 95) / 1000,
    e2eP50: pct(num('e2eMs'), 50) / 1000, e2eP95: pct(num('e2eMs'), 95) / 1000,
    writerOutTok: mean(num('writerOutputTokens')),
    costMean: mean(es.map((e) => e.costUsd)),
    ...extra,
  };
}
/** Usage of optional script fields added by later rounds (beat.acting / intensity ...), if present. */
function fieldUsage(scripts: AnimationScript[]): Record<string, number> {
  const beats = scripts.flatMap((s) => s.beats) as unknown as Record<string, unknown>[];
  const out: Record<string, number> = {};
  if (beats.some((b) => b.intensity !== undefined)) out.intensityMean = mean(beats.flatMap((b) => Object.values((b.intensity ?? {}) as Record<string, number>)));
  return out;
}

// ---------------- 2c. downstream: Tier 1/2/3 + realism ----------------
let cap: Capturer | undefined;
const shown = (c: HumanoidClip) => (rootSpread(c) > 2.5 ? inPlace(c) : c);
const sheetFile = (clip: HumanoidClip, big: boolean) => `${OUT}/sheets/${hash(clip.keys, (clip as { lagMs?: unknown }).lagMs, clip.durationMs)}${big ? '-4x4' : ''}.png`;
/** The clip's 4x4 sheet path (rendered if missing). */
async function sheetPath(clip: HumanoidClip): Promise<string> { await sheet(clip, true); return sheetFile(clip, true); }
async function sheet(clip: HumanoidClip, big = false): Promise<Buffer> {
  const p = sheetFile(clip, big);
  if (existsSync(p)) return readFileSync(p);
  const { createCapturer } = await import('../src/humanoid/capture.js');
  cap ??= await createCapturer();
  const png = await cap.contactSheet(shown(clip), big ? { title: false, cols: 4, rows: 4, tileWidth: 300 } : { title: false });
  writeFileSync(p, png);
  return png;
}
const clipKey = (c: HumanoidClip, d: SequenceDecision) => hash(c.keys, (c as { lagMs?: unknown }).lagMs, d.prompt, d.plan.beats);

async function judges(round: string, f: RoundFile) {
  const ids = Object.keys(f.entries);
  const compiled = new Map(ids.map((id) => [id, compileClip(f.entries[id].decision)]));
  // Tier 1 (offline)
  let hard = 0, pass = 0, n = 0;
  for (const id of ids) {
    const c = compiled.get(id)!;
    const res = runHumanoidChecks(c, sampleTrace(c, recommendedSampleCount(c)), f.entries[id].decision);
    hard += res.some((r) => !r.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(r.name)) ? 1 : 0;
    pass += res.filter((r) => r.pass).length / res.length; n++;
  }
  for (const id of ids) { await sheet(compiled.get(id)!); await sheet(compiled.get(id)!, true); } // render serially (one browser)
  const per: Record<string, { t2?: { matches?: number; adherence?: number }; t3?: Record<string, number> }> = {};
  await pool(ids, 4, async (id) => {
    const d = f.entries[id].decision, c = compiled.get(id)!;
    const ck = clipKey(c, d);
    const png = await sheet(c);
    const k2 = `t2:${ck}`;
    if (!cache[k2]) {
      const r = await retry(() => runHumanoidTier2({ prompt: d.prompt, beats: d.plan.beats }, png), `tier2 ${id}`);
      if (r) {
        const pb = r.perBeat.filter((x): x is number => typeof x === 'number');
        spent += r.costUsd ?? 0;
        put(k2, { matches: r.results.find((x) => x.name === 'matches_prompt')?.probability, adherence: pb.length ? mean(pb) : undefined });
      }
    }
    const k3 = `t3:${ck}`;
    if (!cache[k3]) {
      const r = await retry(() => runHumanoidTier3({ clip: c, trace: sampleTrace(c, recommendedSampleCount(c)), decision: d, sheetPng: png }), `tier3 ${id}`);
      if (r) { spent += r.costUsd ?? 0; put(k3, r.scores); }
    }
    per[id] = { t2: cache[k2], t3: cache[k3] };
  });
  saveCache();
  writeFileSync(`${roundDir(round)}/judges.json`, JSON.stringify(per, null, 1));
  const t3keys = Object.keys(Object.values(per).find((x) => x.t3)?.t3 ?? {});
  const t3 = Object.fromEntries(t3keys.map((k) => [k, mean(Object.values(per).map((x) => x.t3?.[k]).filter((v): v is number => typeof v === 'number'))]));
  return {
    tier1Hard: hard, tier1Pass: pass / n,
    t2Match: mean(Object.values(per).map((x) => x.t2?.matches).filter((v): v is number => typeof v === 'number')),
    t2Adherence: mean(Object.values(per).map((x) => x.t2?.adherence).filter((v): v is number => typeof v === 'number')),
    t3, t3Mean: mean(Object.values(t3)),
  };
}

function realism(round: string): Promise<{ headline: number; std: number } | undefined> {
  const evalIds = evalSet.items.map((i) => i.id);
  const f = readJson<RoundFile>(decisionsPath(round));
  if (evalIds.some((id) => !f.entries[id])) { console.log('  realism skipped (eval20 incomplete)'); return Promise.resolve(undefined); }
  const label = `scriptiter-${round}`;
  return new Promise((res) => {
    const c = spawn('npx', ['tsx', 'scripts/scorecard-seeds.ts', label, '--seeds', '4', '--decisions', decisionsPath(round)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    c.stderr.on('data', (d) => (err += d));
    c.on('exit', (code) => {
      if (code !== 0) { console.warn(`  realism failed: ${err.slice(-500)}`); return res(undefined); }
      const j = readJson<{ headline: number; headlineStd: number }>(`out/quality/${label}-seeds.json`);
      res({ headline: j.headline, std: j.headlineStd });
    });
  });
}

// ---------------- 2d. pairwise vs another round ----------------
const PREF_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    expressive: { type: 'string', enum: ['1', '2', 'tie'], description: 'Which is more expressive and appealing while still natural?' },
    natural: { type: 'string', enum: ['1', '2', 'tie'], description: 'Which looks more natural and physically plausible?' },
    prompt: { type: 'string', enum: ['1', '2', 'tie'], description: 'Which performs the prompt more clearly?' },
    reason: { type: 'string' },
  },
  required: ['expressive', 'natural', 'prompt', 'reason'],
};
async function pairwise(refRound: string, candRound: string) {
  const A = readJson<RoundFile>(decisionsPath(refRound)), B = readJson<RoundFile>(decisionsPath(candRound));
  const ids = Object.keys(B.entries).filter((id) => A.entries[id] && (!only || only.includes(id)));
  const ask = async (prompt: string, first: Buffer, second: Buffer) => {
    const text = [
      `Prompt: "${prompt}". Two candidate animations of this prompt on a plain wooden mannequin (no face, no fingers). Image 1 is candidate 1, image 2 is candidate 2; each is a 4x4 contact sheet, time runs left to right, top to bottom, each tile labelled with its time.`,
      'Judge as a senior character animator. expressive: which animation is more expressive and appealing (clear acting and intent, attitude, anticipation and reactions, varied timing) while still natural? natural: which looks more natural and physically plausible? prompt: which performs the prompt more clearly? Answer "tie" only when genuinely equivalent.',
    ].join('\n');
    const v = await callVision({ system: 'You are a senior character animator comparing two humanoid animations of the same prompt.', text, images: [first, second], schemaName: 'script_pref', schema: PREF_SCHEMA }, {});
    spent += estimateCost(v.model, v.inputTokens, v.outputTokens);
    return v.json as Record<string, string>;
  };
  const res: Record<string, Record<string, string>> = {};
  for (const id of ids) { await sheet(compileClip(A.entries[id].decision), true); await sheet(compileClip(B.entries[id].decision), true); }
  await pool(ids, 4, async (id) => {
    const ca = compileClip(A.entries[id].decision), cb = compileClip(B.entries[id].decision);
    const key = hash('pref-v1', clipKey(ca, A.entries[id].decision), clipKey(cb, B.entries[id].decision));
    if (!cache[key]) {
      const sa = await sheet(ca, true), sb = await sheet(cb, true);
      const r = await retry(() => Promise.all([ask(B.entries[id].prompt, sa, sb), ask(B.entries[id].prompt, sb, sa)]), `pairwise ${id}`);
      if (!r) return;
      put(key, { ab: r[0], ba: r[1] });
    }
    const { ab, ba } = cache[key];
    const w: Record<string, string> = {};
    for (const q of ['expressive', 'natural', 'prompt']) {
      const o1 = ab[q] === '1' ? 'ref' : ab[q] === '2' ? 'cand' : 'tie';
      const o2 = ba[q] === '1' ? 'cand' : ba[q] === '2' ? 'ref' : 'tie';
      w[q] = o1 === o2 ? o1 : 'tie';
    }
    w.reason = ba.reason;
    res[id] = w;
  });
  saveCache();
  const tally = Object.fromEntries(['expressive', 'natural', 'prompt'].map((q) => {
    const v = Object.values(res).map((r) => r[q]);
    const cand = v.filter((x) => x === 'cand').length, ref = v.filter((x) => x === 'ref').length, tie = v.filter((x) => x === 'tie').length;
    return [q, { cand, ref, tie, winRate: (cand + 0.5 * tie) / Math.max(1, v.length) }];
  }));
  writeFileSync(`${roundDir(candRound)}/pairwise-vs-${refRound}.json`, JSON.stringify({ tally, res }, null, 1));
  return tally as Record<string, { cand: number; ref: number; tie: number; winRate: number }>;
}

// ---------------- summary / table ----------------
async function scoreRound(round: string) {
  const f = readJson<RoundFile>(decisionsPath(round));
  const st = structural(f);
  console.log(`[iter] ${round} structural`, JSON.stringify(st));
  const cr = await critic(round, f);
  console.log(`[iter] ${round} critic`, JSON.stringify(cr));
  const jd = await judges(round, f);
  console.log(`[iter] ${round} judges`, JSON.stringify(jd));
  const prevRound = val('--prev');
  const pw = prevRound ? await pairwise(prevRound, round) : undefined;
  if (pw) console.log(`[iter] ${round} vs ${prevRound}`, JSON.stringify(pw));
  const rl = has('--no-realism') ? undefined : await realism(round);
  const summary = { round, variant: f.variant, mode: f.mode, structural: st, critic: cr, judges: jd, realism: rl, pairwise: pw ? { vs: prevRound, ...pw } : undefined, spentUsd: spent };
  writeFileSync(`${roundDir(round)}/summary.json`, JSON.stringify(summary, null, 1));
  console.log(`[iter] ${round} summary -> ${roundDir(round)}/summary.json (judge spend this run $${spent.toFixed(2)})`);
  return summary;
}

const pick = (o: Record<string, unknown>, ks: string[]) => Object.fromEntries(ks.map((k) => [k, o[k]]));
const f2 = (x: unknown, d = 2) => (typeof x === 'number' && Number.isFinite(x) ? x.toFixed(d) : '–');
function table(rounds: string[]) {
  const S = rounds.map((r) => ({ ...readJson<any>(`${roundDir(r)}/summary.json`), structural: { ...readJson<any>(`${roundDir(r)}/summary.json`).structural, ...pick(structural(readJson<RoundFile>(decisionsPath(r))), ['oneBeat', 'holdCv']) } }));
  const rows = [
    '| round | critic mean | spec | acting | princ | char | struct | stage | fidel | beats | 1-beat | hold CV | directed | distinct poses | poses/prompt | head | ws | timing CV | repair | T1 hard | T2 match | T2 beats | T3 mean | T3 expr | T3 nat | realism | expressive win vs prev | natural win | writer P50/P95 s | e2e P50/P95 s |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...S.map((s) => {
      const c = s.critic, t = s.structural, j = s.judges, p = s.pairwise;
      return `| ${s.round} | **${f2(c.mean)}** | ${f2(c.specificity)} | ${f2(c.acting)} | ${f2(c.principles)} | ${f2(c.character)} | ${f2(c.structure)} | ${f2(c.stageability)} | ${f2(c.fidelity)} | ${f2(t.beatsMean, 1)} | ${f2(t.oneBeat)} | ${f2(t.holdCv)} | ${f2(t.directedFrac)} | ${t.distinctPoses} | ${f2(t.posesPerPrompt, 1)} | ${f2(t.headActive)} | ${f2(t.weightShift)} | ${f2(t.timingCv)} | ${f2(t.repairRate)} | ${j.tier1Hard} | ${f2(j.t2Match)} | ${f2(j.t2Adherence)} | ${f2(j.t3Mean)} | ${f2(j.t3?.expressiveness)} | ${f2(j.t3?.naturalness)} | ${s.realism ? f2(s.realism.headline, 3) : '–'} | ${p ? `${f2(p.expressive.winRate)} (${p.expressive.cand}-${p.expressive.ref}-${p.expressive.tie} vs ${p.vs})` : '–'} | ${p ? f2(p.natural.winRate) : '–'} | ${f2(t.writerP50, 1)}/${f2(t.writerP95, 1)} | ${f2(t.e2eP50, 1)}/${f2(t.e2eP95, 1)} |`;
    }),
  ];
  console.log(rows.join('\n'));
}

function show(round: string, id: string) {
  const f = readJson<RoundFile>(decisionsPath(round));
  const e = f.entries[id];
  console.log(formatScript(e.decision.plan.script!));
  for (const b of e.decision.beats) console.log(`  b${b.beatIndex + 1}: ${BODY_PARTS.map((p: BodyPart) => `${p}=${b.active?.[p] === false ? '(hold)' : b.poses[p]}`).join(' ')} root=${b.root}${b.steps ? `x${b.steps}` : ''}${b.turnDeg ? `@${b.turnDeg}` : ''} ${b.tempo}/${b.easing}${b.flourish && b.flourish.kind !== 'none' ? ` flourish=${b.flourish.kind}` : ''}`);
  const c = existsSync(`${roundDir(round)}/critic.json`) ? readJson<Record<string, any>>(`${roundDir(round)}/critic.json`)[id] : undefined;
  if (c) console.log(`critic: ${CRITIC_KEYS.map((k) => `${k} ${c[k]}`).join(', ')}\n  weakest: ${c.weakest}\n  ${c.suggestions.join('\n  ')}`);
}

async function main() {
  try {
    if (cmd === 'round') { await record(argv[1]); await scoreRound(argv[1]); }
    else if (cmd === 'write') await record(argv[1]);
    else if (cmd === 'score') await scoreRound(argv[1]);
    else if (cmd === 'pairwise') console.log(JSON.stringify(await pairwise(argv[1], argv[2]), null, 1));
    else if (cmd === 'table') table(argv.slice(1).filter((x) => !x.startsWith('--')));
    else if (cmd === 'show') show(argv[1], argv[2]);
    else if (cmd === 'sheet') for (const r of argv.slice(2).filter((x) => !x.startsWith('--'))) console.log(r, await sheetPath(compileClip(readJson<RoundFile>(decisionsPath(r)).entries[argv[1]].decision)));
    else throw new Error('usage: script-iterate.ts round|write|score|pairwise|table|show ...');
  } finally {
    saveCache();
    await cap?.close();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
