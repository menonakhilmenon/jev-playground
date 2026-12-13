// Decision tree A/B (docs/tree.md): flat vs tree decisions on the same prompts, the same scripts and the same seeds.
//
//   npx tsx scripts/tree-eval.ts record [--variants flat,flat_b,tree] [--sets eval20,extra,gangnam] [--only id,id] [--pool 4] [--fresh]
//       HumanoidService.run with the UI defaults (script planner fast, self-correct light, real motion auto, timeline
//       auto, critic off) per prompt and variant. The writers are memoised (out/tree/plans.json), so every variant of
//       a prompt stages the SAME script; flat_b repeats flat (the noise floor of the decision calls). The A/B uses the
//       held-out association table (out/tree/assoc-heldout.json: without the eval20 reference takes) via TREE_ASSOC.
//       -> out/tree/runs/<key>__<variant>.json ({ decision, clip, ms }) + out/tree/runs.json (index)
//   npx tsx scripts/tree-eval.ts metrics [--pairs tree:flat,flat_b:flat]
//       per clip: coordination (src/humanoid/quality/coord.ts) vs mocap, puppet linkCorr, jitter, Tier 1 hard fails,
//       decision calls and latency; paired differences with bootstrap 95% CIs -> out/tree/metrics.md|json
//   npx tsx scripts/tree-eval.ts judge [--pairs tree:flat,flat_b:flat] [--repeat 2]
//       combined judge per clip (repeat = independent re-judgings for the spread), astra pairwise per pair (both
//       orders) -> out/tree/judge.md|json
//   npx tsx scripts/tree-eval.ts export --variant tree   eval20 decisions for scripts/quality-scorecard.ts --decisions
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import { compileClip, sampleTrace } from '../src/humanoid/index.js';
import { HUMANOID_HARD_CHECKS, judgeHumanoid, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/index.js';
import { leakageExclusion, loadMotionLibrary } from '../src/humanoid/motionlib/library.js';
import { planAnchor } from '../src/humanoid/anchor/types.js';
import type { Capturer } from '../src/humanoid/capture.js';
import { ScriptWriter } from '../src/humanoid/direct/script.js';
import { TimelineWriter } from '../src/humanoid/timeline/script.js';
import { coordStats, COORD_KEYS, type CoordStats } from '../src/humanoid/quality/coord.js';
import { puppetStats } from '../src/humanoid/secondary/puppet.js';
import { findPops, jitterStats, jitterSummary, sampleFrames } from '../src/humanoid/quality/jitter.js';
import { trackToClip } from '../src/humanoid/realism/v2.js';
import { gunzipSync } from 'node:zlib';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const cmd = argv[0];
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const has = (f: string) => argv.includes(f);
const only = val('--only')?.split(',');
const OUT = 'out/tree';
mkdirSync(`${OUT}/runs`, { recursive: true });
const hash = (x: unknown) => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 20);
const seedOf = (id: string) => parseInt(hash(id).slice(0, 8), 16) >>> 0;

// ---------------- prompt sets ----------------
type SetName = 'eval20' | 'extra' | 'gangnam';
interface Item { key: string; set: SetName; id: string; prompt: string; seed: number; ref?: string }
const EXTRA = [
  { id: 'walk_wave', prompt: 'Walks forward while waving with the right hand' },
  { id: 'emotional', prompt: 'Slumps down, devastated, and buries his face in his hands' },
  { id: 'bow', prompt: 'Takes a deep, respectful bow' },
  { id: 'gangnam', prompt: 'do the gangnam style' },
  { id: 'ymca', prompt: 'do the YMCA dance' },
  { id: 'jump', prompt: 'Jumps up in excitement with both arms raised' },
  { id: 'proud_walk', prompt: 'Walks forward proudly, swinging his arms' },
  { id: 'look_point', prompt: 'Looks to the left and points at something over there' },
];
function items(sets: SetName[]): Item[] {
  const out: Item[] = [];
  if (sets.includes('eval20')) {
    const e = JSON.parse(readFileSync('data/quality/eval-set.json', 'utf8')) as { items: { id: string; prompt: string }[] };
    for (const x of e.items) out.push({ key: `eval20__${x.id}`, set: 'eval20', id: x.id, prompt: x.prompt, seed: seedOf(x.id), ref: x.id });
  }
  if (sets.includes('extra')) for (const x of EXTRA) out.push({ key: `extra__${x.id}`, set: 'extra', id: x.id, prompt: x.prompt, seed: seedOf(x.id) });
  if (sets.includes('gangnam')) for (let s = 201; s <= 204; s++) out.push({ key: `gangnam__s${s}`, set: 'gangnam', id: `s${s}`, prompt: 'do the gangnam style', seed: s });
  return out.filter((x) => !only || only.includes(x.id));
}

const VARIANTS: Record<string, Record<string, unknown>> = {
  flat: { decisionTree: 'flat' },
  flat_b: { decisionTree: 'flat' },
  tree: { decisionTree: 'tree' },
  // ablations: same request, run with env TREE_PASSES / TREE_BETA set for the whole record process
  tree_p1: { decisionTree: 'tree' },
  tree_b0: { decisionTree: 'tree' },
};
const UI = { mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', selfCorrect: { rounds: 2, allowReference: false, allowScript: false }, realMotion: 'auto', timeline: 'auto' };

interface RunIdx { key: string; set: SetName; id: string; prompt: string; variant: string; file: string; ms: number; decideMs: number; calls: number; treeCalls: number; treeMs: number; treeChanges: number; costUsd: number; anchored: boolean; timeline: boolean; segments: number; error?: string }
const IDX = `${OUT}/runs.json`;
const loadIdx = (): Record<string, RunIdx> => (existsSync(IDX) ? JSON.parse(readFileSync(IDX, 'utf8')) : {});

async function pool<T>(xs: T[], n: number, f: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (i < xs.length) await f(xs[i++]); }));
}

// ---------------- memoised writers: every variant stages the same script ----------------
const PLANS = `${OUT}/plans.json`;
const planStore: Record<string, unknown> = existsSync(PLANS) ? JSON.parse(readFileSync(PLANS, 'utf8')) : {};
const inflight = new Map<string, Promise<unknown>>();
let planDirty = 0;
async function memo<T>(k: string, f: () => Promise<T>): Promise<T> {
  if (k in planStore) return structuredClone(planStore[k]) as T;
  if (!inflight.has(k)) inflight.set(k, f().then((v) => { planStore[k] = v; planDirty++; writeFileSync(PLANS, JSON.stringify(planStore)); return v; }));
  return structuredClone(await inflight.get(k)!) as T;
}
// run-dependent fields (wall-clock latency, cost, the tree flag) do not identify a plan
const planKey = (p: unknown) => { const { decisionTree: _t, latencyMs: _l, costUsd: _c, ...rest } = p as Record<string, unknown>; return rest; };
class MemoWriter extends ScriptWriter {
  override write(prompt: string, personality?: string) { return memo(`w|${hash([this.mode, prompt, personality])}`, () => super.write(prompt, personality)); }
  override writeAnchored(...a: Parameters<ScriptWriter['writeAnchored']>) { return memo(`a|${hash([this.mode, a])}`, () => super.writeAnchored(...a)); }
  override repair(plan: Parameters<ScriptWriter['repair']>[0], req: Parameters<ScriptWriter['repair']>[1]) { return memo(`r|${hash([this.mode, planKey(plan), req])}`, () => super.repair(plan, req)); }
}
class MemoTimelineWriter extends TimelineWriter {
  override write(prompt: string, personality?: string) { return memo(`t|${hash([prompt, personality])}`, () => super.write(prompt, personality)); }
}

function sharedCapturer() {
  let p: Promise<Capturer> | undefined;
  let q: Promise<unknown> = Promise.resolve();
  const lock = <T>(f: () => Promise<T>): Promise<T> => { const r = q.then(f); q = r.catch(() => undefined); return r; };
  const factory = async () => {
    p ??= import('../src/humanoid/capture.js').then((m) => m.createCapturer());
    const c = await p;
    return { url: c.url, sheetTimes: c.sheetTimes.bind(c), close: async () => {}, contactSheet: (clip, o) => lock(() => c.contactSheet(clip, o)), frames: (clip, t, o) => lock(() => c.frames(clip, t, o)) } as Capturer;
  };
  return { factory, close: async () => { if (p) await (await p).close(); } };
}

async function record() {
  process.env.TREE_ASSOC ??= `${OUT}/assoc-heldout.json`;
  if (!existsSync(process.env.TREE_ASSOC)) throw new Error(`missing ${process.env.TREE_ASSOC}: npx tsx scripts/tree-assoc.ts --exclude-eval20 --out ${process.env.TREE_ASSOC}`);
  const sets = (val('--sets') ?? 'eval20,extra,gangnam').split(',') as SetName[];
  const variants = (val('--variants') ?? 'flat,flat_b,tree').split(',');
  const idx = loadIdx();
  const lib = loadMotionLibrary();
  const { HumanoidService } = await import('../src/server/humanoid.js');
  const cap = sharedCapturer();
  const its = items(sets);
  // variants of one prompt run in order (flat first writes the memoised script), prompts in parallel
  await pool(its, Number(val('--pool') ?? 4), async (it) => {
    for (const v of variants) {
      const k = `${it.key}__${v}`;
      if (idx[k] && !idx[k].error && !has('--fresh')) continue;
      const dir = mkdtempSync(join(tmpdir(), 'tree-eval-'));
      const motionLibrary = lib && it.ref && lib.index.clips.some((c) => c.id === it.ref) ? lib.withOptions({ exclude: leakageExclusion(it.ref, 'performer_action', lib.index) }) : lib;
      const svc = new HumanoidService({ statePath: join(dir, 'state.json'), benchPath: join(dir, 'bench.json'), offlineJudge: true, capturer: cap.factory, motionLibrary, scriptWriter: new MemoWriter({ mode: 'fast' }), scriptWriterQuality: new MemoWriter({ mode: 'quality' }), log: (m) => { if (/failed|error/i.test(m)) console.log(`  [svc ${it.id}/${v}] ${m}`); } });
      svc.timeline.writers.fast = new MemoTimelineWriter({ mode: 'fast' });
      const t0 = performance.now();
      try {
        const run = await svc.run({ prompt: it.prompt, seed: it.seed, ...UI, ...VARIANTS[v] } as never);
        const d = run.decision;
        const ms = Math.round(performance.now() - t0);
        const raw = d.raw as { tree?: { calls: number; latencyMs: number; changes: unknown[] } } | undefined;
        const file = `${OUT}/runs/${k}.json`;
        writeFileSync(file, JSON.stringify({ decision: d, clip: run.clip, ms }));
        const c = (d.costUsd ?? 0) + ((run as { selfCorrect?: { costUsd?: number } }).selfCorrect?.costUsd ?? 0);
        idx[k] = { key: it.key, set: it.set, id: it.id, prompt: it.prompt, variant: v, file, ms, decideMs: Math.round(d.latencyMs ?? 0), calls: 1 + (raw?.tree?.calls ?? 0), treeCalls: raw?.tree?.calls ?? 0, treeMs: Math.round(raw?.tree?.latencyMs ?? 0), treeChanges: raw?.tree?.changes.length ?? 0, costUsd: c, anchored: !!planAnchor(d.plan), timeline: !!d.timeline, segments: d.beats.filter((b) => b.segment).length };
        console.log(`  ${k.padEnd(44)} ${String(ms).padStart(6)} ms decide ${String(idx[k].decideMs).padStart(5)} tree ${idx[k].treeCalls} calls ${idx[k].treeMs} ms ${idx[k].treeChanges} changes${idx[k].anchored ? ' anchored' : ''}${idx[k].timeline ? ' timeline' : ''}${idx[k].segments ? ` seg ${idx[k].segments}` : ''}`);
      } catch (e) {
        idx[k] = { key: it.key, set: it.set, id: it.id, prompt: it.prompt, variant: v, file: '', ms: 0, decideMs: 0, calls: 0, treeCalls: 0, treeMs: 0, treeChanges: 0, costUsd: 0, anchored: false, timeline: false, segments: 0, error: (e as Error).message };
        console.log(`  ${k} FAILED ${(e as Error).message}`);
      }
      writeFileSync(IDX, JSON.stringify(idx, null, 1));
      await svc.drain();
      await svc.close();
    }
  });
  writeFileSync(PLANS, JSON.stringify(planStore));
  await cap.close();
}

// ---------------- statistics ----------------
const mean = (xs: number[]) => { const f = xs.filter(Number.isFinite); return f.length ? f.reduce((a, b) => a + b, 0) / f.length : NaN; };
function bootCI(diffs: number[], n = 4000): [number, number] {
  const d = diffs.filter(Number.isFinite);
  if (d.length < 2) return [NaN, NaN];
  let s = 12345;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const ms: number[] = [];
  for (let i = 0; i < n; i++) { let t = 0; for (let k = 0; k < d.length; k++) t += d[Math.floor(rnd() * d.length)]; ms.push(t / d.length); }
  ms.sort((a, b) => a - b);
  return [ms[Math.floor(0.025 * n)], ms[Math.floor(0.975 * n)]];
}
const f = (x: number, d = 3) => (Number.isFinite(x) ? x.toFixed(d) : '–');
const pairsArg = () => (val('--pairs') ?? 'tree:flat,flat_b:flat').split(',').map((p) => p.split(':') as [string, string]);

interface ClipMetrics extends CoordStats { linkCorr: number; pops60: number; hfFrac: number; hardFails: string[]; impossible: boolean }
function clipMetrics(clip: HumanoidClip, decision: SequenceDecision): ClipMetrics {
  const c = coordStats(clip);
  const pp = puppetStats(clip);
  const pops = findPops(sampleFrames(clip, 60).s, 60);
  const js = jitterSummary(jitterStats(clip, { fps: 30 }));
  const t1 = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), decision);
  const hard = t1.filter((x) => !x.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name)).map((x) => x.name);
  return { ...c, linkCorr: pp.linkCorr, pops60: pops.length / (clip.durationMs / 1000), hfFrac: js.all.hfFrac, hardFails: hard, impossible: hard.includes('anatomically_impossible') };
}

function realCoord(): Record<string, number> {
  const p = `${OUT}/coord-real.json`;
  if (existsSync(p)) return JSON.parse(readFileSync(p, 'utf8'));
  const idx = JSON.parse(readFileSync('data/motionlib/index.json', 'utf8')) as { clips: { id: string; label: string }[] };
  const tracks = JSON.parse(gunzipSync(readFileSync('data/motionlib/tracks.json.gz')).toString()) as Record<string, Parameters<typeof trackToClip>[0]>;
  const rows = idx.clips.filter((c) => tracks[c.id]).map((c) => { const clip = { ...trackToClip(tracks[c.id]), recorded: true } as HumanoidClip; return { walk: /walk/i.test(c.id + c.label), ...coordStats(clip), linkCorr: puppetStats(clip).linkCorr }; });
  const out: Record<string, number> = {};
  for (const k of [...COORD_KEYS, 'linkCorr'] as const) { out[k] = mean(rows.map((r) => r[k])); out[`${k}_walk`] = mean(rows.filter((r) => r.walk).map((r) => r[k])); }
  writeFileSync(p, JSON.stringify(out, null, 1));
  return out;
}

function metrics() {
  const idx = loadIdx();
  const cache: Record<string, ClipMetrics> = existsSync(`${OUT}/metrics-cache.json`) ? JSON.parse(readFileSync(`${OUT}/metrics-cache.json`, 'utf8')) : {};
  const per: Record<string, ClipMetrics & RunIdx & { clipId: string; scriptHash: string }> = {};
  for (const [k, r] of Object.entries(idx)) {
    if (r.error || !r.file || (only && !only.includes(r.id))) continue;
    const run = JSON.parse(readFileSync(r.file, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
    const ck = `${run.clip.id}|${hash(run.clip.keys.length)}`;
    cache[ck] ??= clipMetrics(run.clip, run.decision);
    per[k] = { ...r, ...cache[ck], clipId: run.clip.id, scriptHash: hash(run.decision.plan.script ?? run.decision.plan.beats) };
  }
  // every variant of a prompt must have staged the same script (memoised writers); report the ones that did not
  const mism = [...new Set(Object.values(per).map((r) => r.key))].filter((k) => new Set(Object.values(per).filter((r) => r.key === k).map((r) => r.scriptHash)).size > 1);
  if (mism.length) console.log(`[tree] script differs between variants (writer memo miss): ${mism.join(', ')}`);
  writeFileSync(`${OUT}/metrics-cache.json`, JSON.stringify(cache));
  const real = realCoord();
  const keys = [...new Set(Object.values(per).map((r) => r.key))];
  const vs = [...new Set(Object.values(per).map((r) => r.variant))];
  const M = ['pcCorr', 'pcMI', 'counterRot', 'armLegOpp', 'kneePelvis', 'linkCorr', 'pops60', 'hfFrac'] as const;
  const md: string[] = ['# Decision tree A/B: metrics', '', `Generated ${new Date().toISOString()} by \`npx tsx scripts/tree-eval.ts metrics\`. ${keys.length} prompts. Same scripts and seeds per prompt; flat_b repeats flat (noise floor).`, ''];
  md.push('## Means per variant (mocap reference: all 174 takes / walks)', '', `| variant | n | ${M.join(' | ')} | hard-fail clips | impossible clips | decide ms p50 | decide ms p95 | calls/gen | tree changes/gen |`, `|---|---|${M.map(() => '---').join('|')}|---|---|---|---|---|---|`);
  const q = (xs: number[], p: number) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; };
  for (const v of vs) {
    const xs = Object.values(per).filter((r) => r.variant === v);
    md.push(`| ${v} | ${xs.length} | ${M.map((m) => `${f(mean(xs.map((x) => x[m])))} (n ${xs.filter((x) => Number.isFinite(x[m])).length})`).join(' | ')} | ${xs.filter((x) => x.hardFails.length).length} | ${xs.filter((x) => x.impossible).length} | ${f(q(xs.map((x) => x.decideMs), 0.5), 0)} | ${f(q(xs.map((x) => x.decideMs), 0.95), 0)} | ${f(mean(xs.map((x) => x.calls)), 2)} | ${f(mean(xs.map((x) => x.treeChanges)), 2)} |`);
  }
  md.push(`| mocap | 174 | ${M.map((m) => (real[m] !== undefined ? `${f(real[m])} / ${f(real[`${m}_walk`])}` : '–')).join(' | ')} | – | – | – | – | – | – |`, '');
  const json: Record<string, unknown> = { real, pairs: {} };
  for (const [a, b] of pairsArg()) {
    md.push(`## ${a} − ${b} (paired by prompt; mean difference [bootstrap 95% CI], n)`, '', '| set | ' + M.join(' | ') + ' | decide ms |', '|---|' + M.map(() => '---').join('|') + '|---|');
    for (const set of ['all', 'eval20', 'extra', 'gangnam', 'changed']) {
      const ks = keys.filter((k) => per[`${k}__${a}`] && per[`${k}__${b}`] && (set === 'all' || (set === 'changed' ? per[`${k}__${a}`].clipId !== per[`${k}__${b}`].clipId : per[`${k}__${a}`].set === set)));
      if (!ks.length) continue;
      const cell = (m: keyof ClipMetrics | 'decideMs') => { const d = ks.map((k) => (per[`${k}__${a}`][m] as number) - (per[`${k}__${b}`][m] as number)); const ci = bootCI(d); return `${f(mean(d))} [${f(ci[0])}, ${f(ci[1])}] (${d.filter(Number.isFinite).length})`; };
      md.push(`| ${set} | ${M.map((m) => cell(m)).join(' | ')} | ${cell('decideMs')} |`);
      (json.pairs as Record<string, unknown>)[`${a}:${b}:${set}`] = Object.fromEntries(M.map((m) => [m, ks.map((k) => (per[`${k}__${a}`][m] as number) - (per[`${k}__${b}`][m] as number))]));
    }
    md.push('');
  }
  // distance to mocap (absolute error) for the coupling metrics
  md.push('## |variant − mocap| (lower = closer to real; walks use the walk reference for armLegOpp / counterRot)', '', `| variant | ${['pcCorr', 'pcMI', 'linkCorr', 'counterRot', 'armLegOpp', 'kneePelvis'].join(' | ')} |`, '|---|---|---|---|---|---|---|');
  for (const v of vs) {
    const xs = Object.values(per).filter((r) => r.variant === v);
    const err = (m: keyof ClipMetrics, ref: number) => f(mean(xs.map((x) => Math.abs((x[m] as number) - ref))));
    md.push(`| ${v} | ${err('pcCorr', real.pcCorr)} | ${err('pcMI', real.pcMI)} | ${err('linkCorr', real.linkCorr)} | ${err('counterRot', real.counterRot_walk)} | ${err('armLegOpp', real.armLegOpp_walk)} | ${err('kneePelvis', real.kneePelvis)} |`);
  }
  md.push('', '## Per prompt', '', `| prompt | ${vs.map((v) => `${v} pcCorr / linkCorr / armLegOpp / pops`).join(' | ')} | tree changes |`, `|---|${vs.map(() => '---').join('|')}|---|`);
  for (const k of keys) md.push(`| ${k} | ${vs.map((v) => { const r = per[`${k}__${v}`]; return r ? `${f(r.pcCorr, 2)} / ${f(r.linkCorr, 2)} / ${f(r.armLegOpp, 2)} / ${f(r.pops60, 1)}` : '–'; }).join(' | ')} | ${per[`${k}__tree`]?.treeChanges ?? '–'} |`);
  writeFileSync(`${OUT}/metrics.md`, md.join('\n') + '\n');
  writeFileSync(`${OUT}/metrics.json`, JSON.stringify({ ...json, per }, null, 1));
  console.log(md.join('\n'));
}

// ---------------- judges ----------------
interface ClipJudge { combined: number; intent?: number; motion?: number }
async function judge() {
  const idx = loadIdx();
  const pairs = pairsArg();
  const repeat = Number(val('--repeat') ?? 1);
  const jc: Record<string, ClipJudge[]> = existsSync(`${OUT}/judge-cache.json`) ? JSON.parse(readFileSync(`${OUT}/judge-cache.json`, 'utf8')) : {};
  const pc: Record<string, { verdicts: Record<string, string>; costUsd: number }> = existsSync(`${OUT}/pair-cache.json`) ? JSON.parse(readFileSync(`${OUT}/pair-cache.json`, 'utf8')) : {};
  const save = () => { writeFileSync(`${OUT}/judge-cache.json`, JSON.stringify(jc)); writeFileSync(`${OUT}/pair-cache.json`, JSON.stringify(pc)); };
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const { evidenceBoard } = await import('../src/humanoid/videojudge/evidence.js');
  const { videoPairOnce, combineOrders, PAIR_KEYS } = await import('../src/humanoid/videojudge/judge.js');
  mkdirSync(`${OUT}/boards`, { recursive: true });
  mkdirSync(`${OUT}/sheets`, { recursive: true });
  const used = [...new Set(pairs.flat())];
  const keys = [...new Set(Object.values(idx).filter((r) => !r.error && (!only || only.includes(r.id))).map((r) => r.key))];
  const rend = new Map<string, { clip: HumanoidClip; sheet: Buffer; board: Buffer; decision: SequenceDecision; prompt: string }>();
  const cap = await createCapturer();
  try {
    for (const k of keys) for (const v of used) {
      const r = idx[`${k}__${v}`];
      if (!r || r.error) continue;
      const run = JSON.parse(readFileSync(r.file, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };
      const clip = run.clip;
      const sp = `${OUT}/sheets/${clip.id}.png`, bp = `${OUT}/boards/${clip.id}.png`;
      const sheet = existsSync(sp) ? readFileSync(sp) : await cap.contactSheet(clip, { title: false });
      if (!existsSync(sp)) writeFileSync(sp, sheet);
      const board = existsSync(bp) ? readFileSync(bp) : (await evidenceBoard(clip, sampleTrace(clip, Math.max(48, recommendedSampleCount(clip))), { capturer: cap })).png;
      if (!existsSync(bp)) writeFileSync(bp, board);
      rend.set(`${k}__${v}`, { clip, sheet, board, decision: run.decision, prompt: r.prompt });
    }
  } finally { await cap.close(); }
  console.log(`[tree] rendered ${rend.size}`);
  const jobs = [...rend.entries()].flatMap(([k, r]) => Array.from({ length: repeat }, (_, i) => ({ k, r, i })));
  await pool(jobs, 6, async ({ k, r, i }) => {
    const list = (jc[r.clip.id] ??= []);
    if (list.length > i) return;
    const anchor = planAnchor(r.decision.plan);
    const d = await judgeHumanoid({ clip: r.clip, trace: sampleTrace(r.clip, recommendedSampleCount(r.clip)), decision: r.decision, sheetPng: r.sheet, ...(anchor ? { moveCard: anchor.card } : {}) }, { tier2: true, tier3: false, video: true, rewardMode: 'combined' });
    for (const e of d.errors) console.log(`  judge ${k} ${e.tier}: ${e.message}`);
    list.push({ combined: d.combined.score, ...(d.combined.intent !== undefined ? { intent: d.combined.intent } : {}), ...(d.combined.motion !== undefined ? { motion: d.combined.motion } : {}) });
    save();
  });
  const pairJobs = keys.flatMap((k) => pairs.map(([a, b]) => ({ k, a, b }))).filter(({ k, a, b }) => rend.has(`${k}__${a}`) && rend.has(`${k}__${b}`));
  await pool(pairJobs, 6, async ({ k, a, b }) => {
    const A = rend.get(`${k}__${a}`)!, B = rend.get(`${k}__${b}`)!;
    if (A.clip.id === B.clip.id) return;
    const pk = `astra:${hash([A.clip.id, B.clip.id, A.prompt])}`;
    if (pc[pk]) return;
    try {
      const [ab, ba] = await Promise.all([videoPairOnce(A.prompt, A.board, B.board, { model: 'gpt-6.3-astra' }), videoPairOnce(A.prompt, B.board, A.board, { model: 'gpt-6.3-astra' })]);
      pc[pk] = { verdicts: combineOrders(ab.json, ba.json, PAIR_KEYS), costUsd: ab.costUsd + ba.costUsd };
      save();
    } catch (e) { console.log(`  astra ${k} ${a}:${b} failed: ${(e as Error).message}`); }
  });
  save();
  // report
  const md: string[] = ['# Decision tree A/B: judges', '', `Generated ${new Date().toISOString()} by \`npx tsx scripts/tree-eval.ts judge\`. Combined = the default reward (docs/judges.md), mean of ${repeat} judging(s) per clip; a combined "win" needs a margin > 0.01. Astra = gpt-6.3-astra pairwise on rendered evidence boards, both orders, disagreement = tie. Identical clips count as ties.`, ''];
  const json: Record<string, unknown> = {};
  const jm = (id: string, m: keyof ClipJudge = 'combined') => mean((jc[id] ?? []).map((x) => x[m] as number));
  // judge self-spread: the same clip judged repeatedly
  const spreads = Object.values(jc).filter((l) => l.length > 1).map((l) => Math.max(...l.map((x) => x.combined)) - Math.min(...l.map((x) => x.combined)));
  md.push(`Combined-judge self-spread (max − min over ${repeat} judgings of the same clip): mean ${f(mean(spreads))}, max ${f(Math.max(...spreads, NaN))} (n ${spreads.length}).`, '');
  for (const [a, b] of pairs) {
    md.push(`## ${a} vs ${b}`, '', '| set | n | identical clips | combined W-L (T) | mean combined a / b | diff [95% CI] | motion W-L (T) | intent W-L (T) | astra overall | astra natural | astra prompt |', '|---|---|---|---|---|---|---|---|---|---|---|');
    for (const set of ['all', 'eval20', 'extra', 'gangnam', 'differs']) {
      const ks = keys.filter((k) => rend.has(`${k}__${a}`) && rend.has(`${k}__${b}`) && (set === 'all' || (set === 'differs' ? rend.get(`${k}__${a}`)!.clip.id !== rend.get(`${k}__${b}`)!.clip.id : k.startsWith(`${set}__`))));
      if (!ks.length) continue;
      const wl = (m: keyof ClipJudge) => { const t = [0, 0, 0]; for (const k of ks) { const x = jm(rend.get(`${k}__${a}`)!.clip.id, m), y = jm(rend.get(`${k}__${b}`)!.clip.id, m); if (!Number.isFinite(x) || !Number.isFinite(y)) continue; if (x - y > 0.01) t[0]++; else if (y - x > 0.01) t[1]++; else t[2]++; } return `${t[0]}-${t[1]} (${t[2]})`; };
      const av = (key: string) => { const t = [0, 0, 0]; for (const k of ks) { const A = rend.get(`${k}__${a}`)!, B = rend.get(`${k}__${b}`)!; if (A.clip.id === B.clip.id) { t[2]++; continue; } const v = pc[`astra:${hash([A.clip.id, B.clip.id, A.prompt])}`]?.verdicts[key]; if (v === 'a') t[0]++; else if (v === 'b') t[1]++; else if (v) t[2]++; } return `${t[0]}-${t[1]} (${t[2]})`; };
      const d = ks.map((k) => jm(rend.get(`${k}__${a}`)!.clip.id) - jm(rend.get(`${k}__${b}`)!.clip.id));
      const ci = bootCI(d);
      const same = ks.filter((k) => rend.get(`${k}__${a}`)!.clip.id === rend.get(`${k}__${b}`)!.clip.id).length;
      md.push(`| ${set} | ${ks.length} | ${same} | ${wl('combined')} | ${f(mean(ks.map((k) => jm(rend.get(`${k}__${a}`)!.clip.id))))} / ${f(mean(ks.map((k) => jm(rend.get(`${k}__${b}`)!.clip.id))))} | ${f(mean(d))} [${f(ci[0])}, ${f(ci[1])}] | ${wl('motion')} | ${wl('intent')} | ${av('overall')} | ${av('natural')} | ${av('matches_prompt')} |`);
      json[`${a}:${b}:${set}`] = { n: ks.length, same, diff: mean(d), ci };
    }
    md.push('');
  }
  writeFileSync(`${OUT}/judge.md`, md.join('\n') + '\n');
  writeFileSync(`${OUT}/judge.json`, JSON.stringify(json, null, 1));
  console.log(md.join('\n'));
}

function exportDecisions() {
  const v = val('--variant') ?? 'tree';
  const idx = loadIdx();
  const entries = Object.fromEntries(Object.values(idx).filter((r) => r.set === 'eval20' && r.variant === v && !r.error).map((r) => { const run = JSON.parse(readFileSync(r.file, 'utf8')); return [r.id, { prompt: r.prompt, decision: run.decision, costUsd: r.costUsd, stats: { e2eMs: r.ms } }]; }));
  const out = val('--out') ?? `${OUT}/decisions-${v}.json`;
  writeFileSync(out, JSON.stringify({ version: 1, recordedAt: new Date().toISOString(), models: { variant: v, request: { ...UI, ...VARIANTS[v] } }, tau: 0.5, entries }) + '\n');
  console.log(`wrote ${out} (${Object.keys(entries).length} entries)`);
}

if (cmd === 'record') await record();
else if (cmd === 'metrics') metrics();
else if (cmd === 'judge') await judge();
else if (cmd === 'export') exportDecisions();
else console.error('usage: tree-eval.ts record | metrics | judge | export (see the header)');
process.exit(0);
