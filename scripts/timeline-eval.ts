// Layered per-part timeline evaluation (docs/timeline.md). Paid results are cached in out/timeline/.
//
//   npx tsx scripts/timeline-eval.ts record-overlap [--only id,id] [--fresh]
//       overlap-rich prompts through the server pipeline: current (beat script) vs timeline (fast), timeline quality
//       (latency), and for the signature-move cards also the timeline writer with anchoring off -> out/timeline/overlap.json
//   npx tsx scripts/timeline-eval.ts record-eval20 [--only id,id]
//       eval20 prompts through the timeline pipeline (fast), seeds of data/quality/decisions-lively.json
//       -> data/quality/decisions-timeline.json (score: scripts/quality-scorecard.ts --decisions <file> --label timeline)
//   npx tsx scripts/timeline-eval.ts judge [--set overlap|eval20] [--no-video] [--no-pairwise]
//       Tier 1, lockstep / onset spread, realism v2, Tier 2 matches_prompt, VLM pairwise (tier3 sheets) and the video
//       judge (evidence boards) timeline vs current -> out/timeline/<set>-report.json|md, boards in out/timeline/boards/
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import { compileClip, sampleTrace } from '../src/humanoid/index.js';
import { HUMANOID_HARD_CHECKS, compareClips, recommendedSampleCount, runHumanoidChecks, runHumanoidTier2 } from '../src/humanoid/judge/index.js';
import { clipSeries, inPlace, rootSpread } from '../src/humanoid/quality/series.js';
import { clipFeatures } from '../src/humanoid/quality/metrics.js';
import { judgeRealismV2 } from '../src/humanoid/realism/v2.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const cmd = argv[0];
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const has = (f: string) => argv.includes(f);
const only = val('--only')?.split(',');
const OUT = 'out/timeline';
mkdirSync(OUT, { recursive: true });

export const OVERLAP_SET: { id: string; prompt: string; card?: boolean }[] = [
  { id: 'walk_wave', prompt: 'Walks forward while waving' },
  { id: 'talk_hands', prompt: 'Talks with their hands while shifting their weight' },
  { id: 'sit_phone', prompt: 'Sits down while looking at their phone' },
  { id: 'box_turn', prompt: 'Picks up a box and turns around' },
  { id: 'nervous', prompt: 'Nervously waits for news' },
  { id: 'bye_walk', prompt: 'Waves goodbye, then walks away' },
  { id: 'gangnam', prompt: 'Does the Gangnam Style dance', card: true },
  { id: 'ymca', prompt: 'Does the YMCA dance', card: true },
];

async function pool<T>(xs: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < xs.length) await fn(xs[i++]); }));
}
const hash = (x: unknown) => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 20);
const seedOf = (id: string) => parseInt(hash(id).slice(0, 8), 16) >>> 0;

async function service() {
  const { HumanoidService } = await import('../src/server/humanoid.js');
  const dir = mkdtempSync(join(tmpdir(), 'tl-eval-'));
  return new HumanoidService({ statePath: join(dir, 'state.json'), benchPath: join(dir, 'bench.json'), offlineJudge: true, capturer: null, log: (m) => { if (/timeline|anchor stage|planner .* failed|router/.test(m)) console.log(`  [svc] ${m}`); } });
}

interface Variant { decision: SequenceDecision; ms: number; writerMs?: number; decideMs?: number; costUsd: number; questions?: number; inputTokens?: number; error?: string }
type Entry = { prompt: string; card?: boolean; variants: Record<string, Variant> };

function variantOf(run: { decision: SequenceDecision }, ms: number): Variant {
  const d = run.decision;
  // router raw: primary.raw is the director's raw (timeline: questionCount; beat script: per-request counts)
  const raw = (d.raw ?? {}) as { primary?: { raw?: { questionCount?: number; calls?: unknown[] } } };
  const q = raw.primary?.raw?.questionCount;
  return {
    decision: d, ms: Math.round(ms), writerMs: Math.round(d.plan.latencyMs ?? 0), decideMs: Math.round(d.latencyMs ?? 0),
    costUsd: (d.costUsd ?? 0) + (d.plan.costUsd ?? 0), ...(q !== undefined ? { questions: q } : {}), ...(d.inputTokens ? { inputTokens: d.inputTokens } : {}),
  };
}

async function recordOverlap() {
  const path = `${OUT}/overlap.json`;
  const prev: Record<string, Entry> = existsSync(path) && !has('--fresh') ? JSON.parse(readFileSync(path, 'utf8')).entries : {};
  const svc = await service();
  const items = OVERLAP_SET.filter((x) => !only || only.includes(x.id));
  const entries: Record<string, Entry> = { ...prev };
  const runs: [string, Record<string, unknown>][] = [
    ['current', {}],
    ['timeline', { timeline: true }],
    ['timeline_quality', { timeline: true, scriptMode: 'quality' }],
  ];
  await pool(items, 3, async (it) => {
    const e: Entry = { prompt: it.prompt, ...(it.card ? { card: true } : {}), variants: {} };
    const vs = it.card ? [...runs, ['timeline_noanchor', { timeline: true, anchor: false }] as [string, Record<string, unknown>]] : runs;
    for (const [name, extra] of vs) {
      const t0 = performance.now();
      try {
        const run = await svc.run({ prompt: it.prompt, mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', seed: seedOf(it.id), ...extra } as never);
        e.variants[name] = variantOf(run, performance.now() - t0);
        const v = e.variants[name];
        const tl = run.decision.timeline;
        console.log(`  ${it.id.padEnd(12)} ${name.padEnd(18)} ${String(v.ms).padStart(6)} ms (writer ${v.writerMs}, decide ${v.decideMs}) $${v.costUsd.toFixed(4)}${tl ? ` ${tl.actions.length} actions` : ` ${run.decision.beats.length} beats`}`);
      } catch (err) {
        console.log(`  ${it.id} ${name} FAILED ${(err as Error).message}`);
      }
    }
    entries[it.id] = e;
  });
  writeFileSync(path, JSON.stringify({ version: 1, recordedAt: new Date().toISOString(), entries }, null, 0) + '\n');
  console.log(`[timeline] wrote ${path}`);
}

async function recordEval20() {
  const src = JSON.parse(readFileSync('data/quality/decisions-lively.json', 'utf8')) as { entries: Record<string, { prompt: string; decision: SequenceDecision }> };
  const out = 'data/quality/decisions-timeline.json';
  const prev = existsSync(out) && only ? JSON.parse(readFileSync(out, 'utf8')).entries : {};
  const svc = await service();
  const ids = Object.keys(src.entries).filter((id) => !only || only.includes(id));
  const entries: Record<string, unknown> = { ...prev };
  let cost = 0;
  await pool(ids, 4, async (id) => {
    const e = src.entries[id];
    const t0 = performance.now();
    const run = await svc.run({ prompt: e.prompt, mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', seed: e.decision.plan.seed ?? seedOf(id), timeline: true } as never);
    const v = variantOf(run, performance.now() - t0);
    cost += v.costUsd;
    const tl = run.decision.timeline;
    console.log(`  ${id.padEnd(36)} ${tl ? `${tl.actions.length} actions` : 'NO TIMELINE'} ${v.ms} ms $${v.costUsd.toFixed(4)}`);
    entries[id] = { prompt: e.prompt, decision: run.decision, costUsd: v.costUsd, stats: { plannerMs: v.writerMs, directorMs: v.decideMs, e2eMs: v.ms, questions: v.questions } };
  });
  const ordered = Object.fromEntries(Object.keys(src.entries).filter((id) => entries[id]).map((id) => [id, entries[id]]));
  writeFileSync(out, JSON.stringify({ version: 1, recordedAt: new Date().toISOString(), models: { writer: 'timeline-fast', decisions: process.env.DECISIONS_MODEL ?? '(default)' }, tau: 0.5, costUsd: cost, entries: ordered }, null, 0) + '\n');
  console.log(`[timeline] wrote ${out}: $${cost.toFixed(4)}`);
}

// ---------------- judge ----------------
interface ClipStats {
  hardFails: string[]; t1Fails: string[]; t1Pass: number; onsetSpreadMs: number | null; lockstep: number | null; envelopeCorr: number | null;
  realism: number; durationMs: number; matchesPrompt?: number;
}
function offline(clip: HumanoidClip, d: SequenceDecision): ClipStats {
  const checks = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), d);
  const f = clipFeatures(clipSeries(clip));
  const r = judgeRealismV2(clip);
  return {
    hardFails: checks.filter((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name)).map((c) => c.name),
    t1Fails: checks.filter((c) => !c.pass).map((c) => c.name),
    t1Pass: checks.filter((c) => c.pass).length / checks.length,
    onsetSpreadMs: f.lockstep.onsetSpreadMs, lockstep: f.lockstep.index, envelopeCorr: f.lockstep.envelopeCorr,
    realism: r.score, durationMs: clip.durationMs,
  };
}

async function judge() {
  const set = (val('--set') ?? 'overlap') as 'overlap' | 'eval20';
  const cachePath = `${OUT}/paid-cache.json`;
  const cache: Record<string, unknown> = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : {};
  const save = () => writeFileSync(cachePath, JSON.stringify(cache));
  // pairs: [id, prompt, A = current, B = timeline, extra variants]
  type Pair = { id: string; prompt: string; vars: Record<string, SequenceDecision>; lat?: Record<string, Variant> };
  let pairs: Pair[];
  if (set === 'overlap') {
    const src = JSON.parse(readFileSync(`${OUT}/overlap.json`, 'utf8')) as { entries: Record<string, Entry> };
    pairs = Object.entries(src.entries).filter(([id]) => !only || only.includes(id)).map(([id, e]) => ({ id, prompt: e.prompt, vars: Object.fromEntries(Object.entries(e.variants).map(([k, v]) => [k, v.decision])), lat: e.variants }));
  } else {
    const cur = JSON.parse(readFileSync('data/quality/decisions-lively.json', 'utf8')).entries as Record<string, { prompt: string; decision: SequenceDecision }>;
    const tl = JSON.parse(readFileSync('data/quality/decisions-timeline.json', 'utf8')).entries as Record<string, { prompt: string; decision: SequenceDecision }>;
    pairs = Object.keys(tl).filter((id) => cur[id] && (!only || only.includes(id))).map((id) => ({ id, prompt: tl[id].prompt, vars: { current: cur[id].decision, timeline: tl[id].decision } }));
  }
  const wantPw = !has('--no-pairwise'), wantVideo = !has('--no-video');
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const { evidenceBoard } = await import('../src/humanoid/videojudge/evidence.js');
  const { videoPairOnce, combineOrders, PAIR_KEYS } = await import('../src/humanoid/videojudge/judge.js');
  const cap = await createCapturer();
  mkdirSync(`${OUT}/boards`, { recursive: true });
  mkdirSync(`${OUT}/sheets`, { recursive: true });
  const rows: Record<string, unknown>[] = [];
  let cost = 0;
  try {
    // renders first (one capturer, sequential), paid calls after (pooled)
    const rend = new Map<string, { clip: HumanoidClip; sheet: Buffer; board?: Buffer; trace: ReturnType<typeof sampleTrace> }>();
    for (const p of pairs) {
      for (const [name, d] of Object.entries(p.vars)) {
        const clip = compileClip(d);
        const shown = rootSpread(clip) > 1.2 ? inPlace(clip) : clip;
        const trace = sampleTrace(clip, Math.max(48, recommendedSampleCount(clip)));
        const sheetPath = `${OUT}/sheets/${set}-${p.id}-${name}.png`;
        const sheet = await cap.contactSheet(shown, { title: false });
        writeFileSync(sheetPath, sheet);
        let board: Buffer | undefined;
        if (wantVideo && (name === 'current' || name === 'timeline' || name === 'timeline_noanchor')) {
          board = (await evidenceBoard(clip, trace, { capturer: cap, renderClip: shown })).png;
          writeFileSync(`${OUT}/boards/${set}-${p.id}-${name}.png`, board);
        }
        rend.set(`${p.id}/${name}`, { clip, sheet, board, trace });
      }
    }
    await pool(pairs, 3, async (p) => {
      const row: Record<string, unknown> = { id: p.id, prompt: p.prompt };
      for (const [name, d] of Object.entries(p.vars)) {
        const r = rend.get(`${p.id}/${name}`)!;
        const st: ClipStats = offline(r.clip, d);
        const k2 = `t2:${hash({ k: r.clip.keys, lv: (r.clip as { lively?: unknown }).lively, b: d.plan.beats, p: p.prompt })}`;
        let t2 = cache[k2] as { matchesPrompt?: number; costUsd: number } | undefined;
        if (!t2) {
          const res = await runHumanoidTier2({ prompt: p.prompt, beats: d.plan.beats }, r.sheet);
          t2 = { matchesPrompt: res.results.find((x) => x.name === 'matches_prompt')?.probability, costUsd: (res as { costUsd?: number }).costUsd ?? 0 };
          cache[k2] = t2; save();
          cost += t2.costUsd;
        }
        st.matchesPrompt = t2.matchesPrompt;
        row[name] = { ...st, ...(p.lat?.[name] ? { ms: p.lat[name].ms, writerMs: p.lat[name].writerMs, decideMs: p.lat[name].decideMs, costUsd: p.lat[name].costUsd, questions: p.lat[name].questions, inputTokens: p.lat[name].inputTokens } : {}), ...(d.timeline ? { actions: d.timeline.actions.length, tracks: new Set(d.timeline.actions.map((a) => a.track)).size } : { beats: d.beats.length }) };
      }
      const B = p.vars.timeline_noanchor ? 'timeline_noanchor' : 'timeline';
      const a = rend.get(`${p.id}/current`), b = rend.get(`${p.id}/${B}`);
      if (a && b && wantPw) {
        const k3 = `t3:${hash({ a: a.clip.id, b: b.clip.id, p: p.prompt })}`;
        let pw = cache[k3] as { winner: string; reasons: string[]; costUsd: number } | undefined;
        if (!pw) {
          const r = await compareClips({ clip: { ...a.clip, prompt: p.prompt }, trace: a.trace, decision: p.vars.current, sheetPng: a.sheet }, { clip: { ...b.clip, prompt: p.prompt }, trace: b.trace, decision: p.vars[B], sheetPng: b.sheet });
          pw = { winner: r.winner === 'A' ? 'current' : r.winner === 'B' ? 'timeline' : 'tie', reasons: r.reasons, costUsd: (r as { costUsd?: number }).costUsd ?? 0 };
          cache[k3] = pw; save();
          cost += pw.costUsd;
        }
        row.pairwise = pw;
      }
      if (a?.board && b?.board && wantVideo) {
        const kv = `vj:${hash({ a: a.clip.id, b: b.clip.id, p: p.prompt })}`;
        let vj = cache[kv] as { verdicts: Record<string, string>; costUsd: number } | undefined;
        if (!vj) {
          const [ab, ba] = await Promise.all([videoPairOnce(p.prompt, a.board, b.board), videoPairOnce(p.prompt, b.board, a.board)]);
          const v = combineOrders(ab.json, ba.json, PAIR_KEYS);
          vj = { verdicts: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x === 'a' ? 'current' : x === 'b' ? 'timeline' : 'tie'])), costUsd: ab.costUsd + ba.costUsd };
          cache[kv] = vj; save();
          cost += vj.costUsd;
        }
        row.video = vj;
      }
      rows.push(row);
      const c = row.current as ClipStats, t = row[B] as ClipStats;
      console.log(`  ${p.id.padEnd(34)} onset ${c.onsetSpreadMs?.toFixed(0)}->${t.onsetSpreadMs?.toFixed(0)} ms realism ${c.realism.toFixed(2)}->${t.realism.toFixed(2)} match ${c.matchesPrompt?.toFixed(2)}->${t.matchesPrompt?.toFixed(2)} hard ${c.hardFails.length}/${t.hardFails.length} pw ${(row.pairwise as { winner?: string })?.winner ?? '-'} video ${(row.video as { verdicts?: Record<string, string> })?.verdicts?.overall ?? '-'}`);
    });
  } finally {
    await cap.close();
  }
  rows.sort((x, y) => pairs.findIndex((p) => p.id === x.id) - pairs.findIndex((p) => p.id === y.id));
  writeFileSync(`${OUT}/${set}-report.json`, JSON.stringify({ set, at: new Date().toISOString(), costUsd: cost, rows }, null, 1));
  writeFileSync(`${OUT}/${set}-report.md`, reportMd(set, rows));
  console.log(reportMd(set, rows));
  console.log(`[timeline] judged ${rows.length} prompts, new paid cost $${cost.toFixed(3)}`);
}

function reportMd(set: string, rows: Record<string, unknown>[]): string {
  const f = (x: number | null | undefined, d = 2) => (x === null || x === undefined || Number.isNaN(x) ? '–' : x.toFixed(d));
  const mean = (xs: (number | null | undefined)[]) => { const v = xs.filter((x): x is number => typeof x === 'number' && !Number.isNaN(x)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN; };
  const B = (r: Record<string, unknown>) => (r.timeline_noanchor ? 'timeline_noanchor' : 'timeline');
  const lines = [
    `# Timeline eval (${set})`, '',
    '| prompt | onset spread ms cur/tl | lockstep idx cur/tl | realism cur/tl | T2 match cur/tl | T1 fails cur/tl | hard cur/tl | tier3 pairwise | video overall | video overlap | video natural |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const r of rows) {
    const c = r.current as ClipStats, t = r[B(r)] as ClipStats;
    const v = (r.video as { verdicts?: Record<string, string> } | undefined)?.verdicts;
    lines.push(`| ${r.prompt}${B(r) === 'timeline_noanchor' ? ' (tl, anchoring off)' : ''} | ${f(c.onsetSpreadMs, 0)}/${f(t.onsetSpreadMs, 0)} | ${f(c.lockstep)}/${f(t.lockstep)} | ${f(c.realism)}/${f(t.realism)} | ${f(c.matchesPrompt)}/${f(t.matchesPrompt)} | ${c.t1Fails.length}/${t.t1Fails.length} | ${c.hardFails.length}/${t.hardFails.length} | ${(r.pairwise as { winner?: string })?.winner ?? '–'} | ${v?.overall ?? '–'} | ${v?.overlap ?? '–'} | ${v?.natural ?? '–'} |`);
  }
  const C = rows.map((r) => r.current as ClipStats), T = rows.map((r) => r[B(r)] as ClipStats);
  const wins = (k: (r: Record<string, unknown>) => string | undefined) => {
    const ws = rows.map(k).filter(Boolean);
    return `${ws.filter((w) => w === 'timeline').length}/${ws.filter((w) => w === 'current').length}/${ws.filter((w) => w === 'tie').length}`;
  };
  lines.push(`| **mean / wins (tl/cur/tie)** | ${f(mean(C.map((x) => x.onsetSpreadMs)), 0)}/${f(mean(T.map((x) => x.onsetSpreadMs)), 0)} | ${f(mean(C.map((x) => x.lockstep)))}/${f(mean(T.map((x) => x.lockstep)))} | ${f(mean(C.map((x) => x.realism)))}/${f(mean(T.map((x) => x.realism)))} | ${f(mean(C.map((x) => x.matchesPrompt)))}/${f(mean(T.map((x) => x.matchesPrompt)))} | ${C.reduce((a, x) => a + x.t1Fails.length, 0)}/${T.reduce((a, x) => a + x.t1Fails.length, 0)} | ${C.reduce((a, x) => a + x.hardFails.length, 0)}/${T.reduce((a, x) => a + x.hardFails.length, 0)} | ${wins((r) => (r.pairwise as { winner?: string })?.winner)} | ${wins((r) => (r.video as { verdicts?: Record<string, string> })?.verdicts?.overall)} | ${wins((r) => (r.video as { verdicts?: Record<string, string> })?.verdicts?.overlap)} | ${wins((r) => (r.video as { verdicts?: Record<string, string> })?.verdicts?.natural)} |`);
  // latency
  const lat = rows.filter((r) => (r.current as { ms?: number }).ms !== undefined);
  if (lat.length) {
    lines.push('', '## Latency and cost (server pipeline, e2e)', '', '| variant | e2e ms mean | writer ms | decide ms | questions | $ / prompt |', '|---|---|---|---|---|---|');
    for (const name of ['current', 'timeline', 'timeline_quality', 'timeline_noanchor']) {
      const xs = lat.map((r) => r[name] as { ms?: number; writerMs?: number; decideMs?: number; questions?: number; costUsd?: number } | undefined).filter((x) => x?.ms !== undefined) as { ms: number; writerMs?: number; decideMs?: number; questions?: number; costUsd?: number }[];
      if (!xs.length) continue;
      lines.push(`| ${name} (${xs.length}) | ${f(mean(xs.map((x) => x.ms)), 0)} | ${f(mean(xs.map((x) => x.writerMs)), 0)} | ${f(mean(xs.map((x) => x.decideMs)), 0)} | ${f(mean(xs.map((x) => x.questions)), 0)} | ${f(mean(xs.map((x) => x.costUsd)), 4)} |`);
    }
  }
  return lines.join('\n') + '\n';
}

const main = cmd === 'record-overlap' ? recordOverlap : cmd === 'record-eval20' ? recordEval20 : cmd === 'judge' ? judge : undefined;
if (!main) { console.error('usage: timeline-eval.ts record-overlap|record-eval20|judge [--set overlap|eval20]'); process.exit(1); }
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
