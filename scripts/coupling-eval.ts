// Joint-angle coupling A/B (docs/coupling.md). Coupling is a compile-time layer, so every variant recompiles the SAME
// recorded decisions: the flat and flat_b runs of the decision-tree A/B (out/tree/runs, scripts/tree-eval.ts: 32
// prompts = eval20 + 8 extras + 4 Gangnam seeds, UI defaults, memoised scripts). flat_b is a second, independent flat
// run of the same prompts: flat_b vs flat is the noise floor of regenerating the decisions.
// The held-out coupling model (out/coupling/model-heldout.json: mined without the eval20 reference takes) is used.
//
//   npx tsx scripts/coupling-eval.ts metrics [--variants a,b,ab,...] [--only id,id]
//       coordination vs mocap, linkCorr, jitter (pops), Tier 1, Gangnam guards, compile + coupling-table latency
//       -> out/coupling/metrics.md|json
//   npx tsx scripts/coupling-eval.ts judge [--pairs a:flat,flat_b:flat] [--repeat 1]
//       combined judge per clip, astra pairwise per pair (both orders) -> out/coupling/judge.md|json
//   npx tsx scripts/coupling-eval.ts export --variant a     eval20 decisions with the variant's coupling setting (scorecard)
//   npx tsx scripts/coupling-eval.ts scorecard --variant a  the quality scorecard on them (held-out model)
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import { sampleTrace } from '../src/humanoid/index.js';
import { compileWithEdits } from '../src/humanoid/critic/edits.js';
import { HUMANOID_HARD_CHECKS, judgeHumanoid, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/index.js';
import { planAnchor } from '../src/humanoid/anchor/types.js';
import { coordStats, type CoordStats } from '../src/humanoid/quality/coord.js';
import { puppetStats } from '../src/humanoid/secondary/puppet.js';
import { findPops, jitterStats, jitterSummary, sampleFrames } from '../src/humanoid/quality/jitter.js';
import { sampleClip, type LaggedClip } from '../src/humanoid/sample.js';
import { setCouplingModel, couplingTable } from '../src/humanoid/coupling/layer.js';
import type { CouplingRequest } from '../src/humanoid/coupling/params.js';
import type { CompiledClip } from '../src/humanoid/compile.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const cmd = argv[0];
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const only = val('--only')?.split(',');
const OUT = 'out/coupling';
const TREE = 'out/tree';
mkdirSync(OUT, { recursive: true });
const hash = (x: unknown) => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 20);
const MODEL = process.env.COUPLING_MODEL ?? `${OUT}/model-heldout.json`;
if (existsSync(MODEL)) setCouplingModel(JSON.parse(readFileSync(MODEL, 'utf8')));
else console.log(`[coupling] ${MODEL} missing: using the committed model (npx tsx scripts/coupling-mine.ts --exclude-eval20 --out ${MODEL})`);

// ---------------- variants: [source decisions, coupling setting] ----------------
const A = { trunk: 'mocap', arms: 'mocap', forearms: 'mocap' } as const;
export const VARIANTS: Record<string, [string, CouplingRequest | null]> = {
  flat: ['flat', null],
  flat_b: ['flat_b', null],
  a: ['flat', { groups: A, mode: 'recouple' }],
  a_nudge: ['flat', { groups: A, mode: 'nudge' }],
  a_add: ['flat', { groups: A, mode: 'add' }],
  a_low: ['flat', { groups: { trunk: 'low', arms: 'low', forearms: 'low' }, mode: 'recouple' }],
  a_high: ['flat', { groups: { trunk: 'high', arms: 'high', forearms: 'high' }, mode: 'recouple' }],
  a_trunk: ['flat', { groups: { trunk: 'mocap' }, mode: 'recouple' }],
  a_arms: ['flat', { groups: { arms: 'mocap', forearms: 'mocap' }, mode: 'recouple' }],
  a_head: ['flat', { groups: { ...A, head: 'mocap' }, mode: 'recouple' }],
  n_trunk: ['flat', { groups: { trunk: 'mocap' }, mode: 'nudge' }],
  n_trunk_high: ['flat', { groups: { trunk: 'high' }, mode: 'nudge' }],
  b: ['flat', { timing: true }],
  ab: ['flat', { groups: A, mode: 'recouple', timing: true }],
  nb: ['flat', { groups: { trunk: 'mocap' }, mode: 'nudge', timing: true }],
  // the same settings on the second flat run (a second paired estimate)
  a_on_b: ['flat_b', { groups: A, mode: 'recouple' }],
  b_on_b: ['flat_b', { timing: true }],
  n_trunk_on_b: ['flat_b', { groups: { trunk: 'mocap' }, mode: 'nudge' }],
};
const variantArg = (def: string) => (val('--variants') ?? def).split(',');

interface RunIdx { key: string; set: string; id: string; prompt: string; variant: string; file: string; error?: string }
const treeIdx = JSON.parse(readFileSync(`${TREE}/runs.json`, 'utf8')) as Record<string, RunIdx>;
const keys = [...new Set(Object.values(treeIdx).filter((r) => !r.error && (!only || only.includes(r.id))).map((r) => r.key))];
const runCache = new Map<string, { decision: SequenceDecision; clip: HumanoidClip }>();
function source(key: string, v: string) {
  const k = `${key}__${v}`;
  if (!runCache.has(k)) { const r = treeIdx[k]; if (!r || r.error) return undefined; runCache.set(k, JSON.parse(readFileSync(r.file, 'utf8'))); }
  return runCache.get(k)!;
}
/** The variant's clip: the recorded decision recompiled (accepted critic edits replayed) with the variant's coupling. */
function clipOf(key: string, v: string): { clip: CompiledClip; decision: SequenceDecision; prompt: string; compileMs: number; tableMs: number } | undefined {
  const [src, setting] = VARIANTS[v];
  const run = source(key, src);
  if (!run) return undefined;
  const decision: SequenceDecision = setting ? { ...run.decision, coupling: setting } : run.decision;
  const t0 = performance.now();
  const clip = compileWithEdits(setting ? decision : { ...decision, coupling: 'off' }) as CompiledClip;
  const compileMs = performance.now() - t0;
  if (!setting && clip.id !== run.clip.id) console.log(`[coupling] ${key}/${v}: recompile differs from the recorded clip`);
  const t1 = performance.now();
  sampleClip(clip, 0); // first sample: builds the per-clip tables (coupling, secondary)
  return { clip, decision, prompt: run.decision.prompt, compileMs, tableMs: performance.now() - t1 };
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

interface Guards { reinsFront?: number; reins?: number; lassoR?: number; lassoTurns?: number; bounce?: number; kneeLift?: number; offHand?: number; impossible: number }
interface ClipMetrics extends CoordStats { linkCorr: number; pops60: number; hfFrac: number; hardFails: string[]; impossible: boolean; guards?: Guards; maxDelta?: number; rmsDelta?: number }
async function clipMetrics(key: string, clip: CompiledClip, decision: SequenceDecision): Promise<ClipMetrics> {
  const c = coordStats(clip);
  const pp = puppetStats(clip);
  const pops = findPops(sampleFrames(clip, 60).s, 60);
  const js = jitterSummary(jitterStats(clip, { fps: 30 }));
  const t1 = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), decision);
  const hard = t1.filter((x) => !x.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name)).map((x) => x.name);
  let guards: Guards | undefined;
  if (key.includes('gangnam')) {
    const { structuralMetrics } = await import('./structural-metrics.js');
    const m = structuralMetrics(clip, decision);
    guards = { reinsFront: m.reins?.front, reins: m.reins?.fwd, lassoR: m.lasso?.radius, lassoTurns: m.lasso?.turns, bounce: m.gallop?.pelvisAmp, kneeLift: mean([m.gallop?.liftL ?? NaN, m.gallop?.liftR ?? NaN]), offHand: m.offHand?.height, impossible: m.impossible };
  }
  const tab = (clip as LaggedClip).coupling ? couplingTable(clip as LaggedClip, () => { throw new Error('table not built'); }) : undefined;
  return { ...c, linkCorr: pp.linkCorr, pops60: pops.length / (clip.durationMs / 1000), hfFrac: js.all.hfFrac, hardFails: hard, impossible: hard.includes('anatomically_impossible'), ...(guards ? { guards } : {}), ...(tab ? { maxDelta: tab.stats.maxAbs, rmsDelta: tab.stats.rms } : {}) };
}

async function metrics() {
  const vs = ['flat', 'flat_b', ...variantArg('a,a_nudge,a_add,a_low,a_high,a_trunk,a_arms,a_head,n_trunk,n_trunk_high,b,ab,nb,a_on_b,b_on_b,n_trunk_on_b')];
  const cacheP = `${OUT}/metrics-cache.json`;
  const cache: Record<string, ClipMetrics> = existsSync(cacheP) ? JSON.parse(readFileSync(cacheP, 'utf8')) : {};
  const per: Record<string, ClipMetrics & { key: string; variant: string; set: string; clipId: string; compileMs: number; tableMs: number }> = {};
  for (const key of keys) for (const v of vs) {
    const c = clipOf(key, v);
    if (!c) continue;
    const ck = `${c.clip.id}|${c.clip.keys.length}|${hash(MODEL)}`;
    cache[ck] ??= await clipMetrics(key, c.clip, c.decision);
    per[`${key}__${v}`] = { ...cache[ck], key, variant: v, set: key.split('__')[0], clipId: c.clip.id, compileMs: c.compileMs, tableMs: c.tableMs };
  }
  writeFileSync(cacheP, JSON.stringify(cache));
  const real = JSON.parse(readFileSync(`${TREE}/coord-real.json`, 'utf8')) as Record<string, number>;
  const M = ['pcCorr', 'pcMI', 'counterRot', 'armLegOpp', 'kneePelvis', 'linkCorr', 'pops60', 'hfFrac'] as const;
  const md: string[] = ['# Coupling A/B: metrics', '', `Generated ${new Date().toISOString()} by \`npx tsx scripts/coupling-eval.ts metrics\`. ${keys.length} prompts; every variant recompiles the recorded flat (or flat_b) decisions. Model: ${MODEL}.`, ''];
  md.push('## Means per variant (mocap: all 174 takes / walks)', '', `| variant | n | ${M.join(' | ')} | hard-fail clips | impossible | clips changed | max delta deg (mean) | compile ms p50 | table ms p50 |`, `|---|---|${M.map(() => '---').join('|')}|---|---|---|---|---|---|`);
  const q = (xs: number[], p: number) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; };
  for (const v of vs) {
    const xs = Object.values(per).filter((r) => r.variant === v);
    const base = VARIANTS[v][0];
    const changed = xs.filter((x) => per[`${x.key}__${base}`] && per[`${x.key}__${base}`].clipId !== x.clipId).length;
    md.push(`| ${v} | ${xs.length} | ${M.map((m) => f(mean(xs.map((x) => x[m])))).join(' | ')} | ${xs.filter((x) => x.hardFails.length).length} | ${xs.filter((x) => x.impossible).length} | ${changed} | ${f(mean(xs.map((x) => x.maxDelta ?? NaN)), 1)} | ${f(q(xs.map((x) => x.compileMs), 0.5), 0)} | ${f(q(xs.map((x) => x.tableMs), 0.5), 0)} |`);
  }
  md.push(`| mocap | 174 | ${M.map((m) => (real[m] !== undefined ? `${f(real[m])} / ${f(real[`${m}_walk`])}` : '–')).join(' | ')} | | | | | | |`, '');
  md.push('## Paired differences vs the variant\'s own source (mean [bootstrap 95% CI], n); flat_b − flat = noise floor', '', '| variant − source | set | ' + M.join(' | ') + ' |', '|---|---|' + M.map(() => '---').join('|') + '|');
  const json: Record<string, unknown> = { real, pairs: {} };
  for (const v of vs.filter((x) => x !== 'flat')) {
    const b = v === 'flat_b' ? 'flat' : VARIANTS[v][0];
    for (const set of ['all', 'eval20', 'extra', 'gangnam']) {
      const ks = keys.filter((k) => per[`${k}__${v}`] && per[`${k}__${b}`] && (set === 'all' || k.startsWith(`${set}__`)));
      if (!ks.length) continue;
      const cell = (m: keyof ClipMetrics) => { const d = ks.map((k) => (per[`${k}__${v}`][m] as number) - (per[`${k}__${b}`][m] as number)); const ci = bootCI(d); return `${f(mean(d))} [${f(ci[0])}, ${f(ci[1])}] (${d.filter(Number.isFinite).length})`; };
      md.push(`| ${v} − ${b} | ${set} | ${M.map((m) => cell(m)).join(' | ')} |`);
      (json.pairs as Record<string, unknown>)[`${v}:${b}:${set}`] = Object.fromEntries(M.map((m) => [m, ks.map((k) => (per[`${k}__${v}`][m] as number) - (per[`${k}__${b}`][m] as number))]));
    }
  }
  md.push('', '## |variant − mocap| (walk reference for counterRot / armLegOpp)', '', '| variant | pcCorr | pcMI | linkCorr | counterRot | armLegOpp | kneePelvis |', '|---|---|---|---|---|---|---|');
  for (const v of vs) {
    const xs = Object.values(per).filter((r) => r.variant === v);
    const err = (m: keyof ClipMetrics, ref: number) => f(mean(xs.map((x) => Math.abs((x[m] as number) - ref))));
    md.push(`| ${v} | ${err('pcCorr', real.pcCorr)} | ${err('pcMI', real.pcMI)} | ${err('linkCorr', real.linkCorr)} | ${err('counterRot', real.counterRot_walk)} | ${err('armLegOpp', real.armLegOpp_walk)} | ${err('kneePelvis', real.kneePelvis)} |`);
  }
  md.push('', '## Gangnam guards (means over the 4 seeds + the extra gangnam prompt)', '', '| variant | reins front | reins fwd | lasso radius | lasso turns | bounce | knee lift | off-hand height | impossible |', '|---|---|---|---|---|---|---|---|---|');
  for (const v of vs) {
    const xs = Object.values(per).filter((r) => r.variant === v && r.guards);
    const g = (m: keyof Guards) => f(mean(xs.map((x) => x.guards![m] as number)));
    md.push(`| ${v} | ${g('reinsFront')} | ${g('reins')} | ${g('lassoR')} | ${g('lassoTurns')} | ${g('bounce')} | ${g('kneeLift')} | ${g('offHand')} | ${xs.reduce((s, x) => s + x.guards!.impossible, 0)} |`);
  }
  writeFileSync(`${OUT}/metrics.md`, md.join('\n') + '\n');
  writeFileSync(`${OUT}/metrics.json`, JSON.stringify({ ...json, per }, null, 1));
  console.log(md.join('\n'));
}

// ---------------- judges ----------------
interface ClipJudge { combined: number; intent?: number; motion?: number }
async function pool<T>(xs: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (i < xs.length) await fn(xs[i++]); }));
}
async function judge() {
  const pairs = (val('--pairs') ?? 'a:flat,b:flat,flat_b:flat').split(',').map((p) => p.split(':') as [string, string]);
  const repeat = Number(val('--repeat') ?? 1);
  // judged clips are keyed by clip id: the tree A/B already judged flat and flat_b (same ids when recompiled)
  for (const c of ['judge-cache.json', 'pair-cache.json']) if (!existsSync(`${OUT}/${c}`) && existsSync(`${TREE}/${c}`)) copyFileSync(`${TREE}/${c}`, `${OUT}/${c}`);
  const jc: Record<string, ClipJudge[]> = existsSync(`${OUT}/judge-cache.json`) ? JSON.parse(readFileSync(`${OUT}/judge-cache.json`, 'utf8')) : {};
  const pc: Record<string, { verdicts: Record<string, string>; costUsd: number }> = existsSync(`${OUT}/pair-cache.json`) ? JSON.parse(readFileSync(`${OUT}/pair-cache.json`, 'utf8')) : {};
  const save = () => { writeFileSync(`${OUT}/judge-cache.json`, JSON.stringify(jc)); writeFileSync(`${OUT}/pair-cache.json`, JSON.stringify(pc)); };
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const { evidenceBoard } = await import('../src/humanoid/videojudge/evidence.js');
  const { videoPairOnce, combineOrders, PAIR_KEYS } = await import('../src/humanoid/videojudge/judge.js');
  for (const d of ['boards', 'sheets']) mkdirSync(`${OUT}/${d}`, { recursive: true });
  const used = [...new Set(pairs.flat())];
  const rend = new Map<string, { clip: HumanoidClip; sheet: Buffer; board: Buffer; decision: SequenceDecision; prompt: string }>();
  const cap = await createCapturer();
  try {
    for (const k of keys) for (const v of used) {
      const c = clipOf(k, v);
      if (!c) continue;
      const id = c.clip.id;
      const find = (d: string) => [`${OUT}/${d}/${id}.png`, `${TREE}/${d}/${id}.png`].find(existsSync);
      const sp = find('sheets'), bp = find('boards');
      const sheet = sp ? readFileSync(sp) : await cap.contactSheet(c.clip, { title: false });
      if (!sp) writeFileSync(`${OUT}/sheets/${id}.png`, sheet);
      const board = bp ? readFileSync(bp) : (await evidenceBoard(c.clip, sampleTrace(c.clip, Math.max(48, recommendedSampleCount(c.clip))), { capturer: cap })).png;
      if (!bp) writeFileSync(`${OUT}/boards/${id}.png`, board);
      rend.set(`${k}__${v}`, { clip: c.clip, sheet, board, decision: c.decision, prompt: c.prompt });
    }
  } finally { await cap.close(); }
  console.log(`[coupling] rendered ${rend.size}`);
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
  const md: string[] = ['# Coupling A/B: judges', '', `Generated ${new Date().toISOString()} by \`npx tsx scripts/coupling-eval.ts judge\`. Combined = the default reward (docs/judges.md), mean of ${repeat} judging(s) per clip; a combined "win" needs a margin > 0.01. Astra = gpt-6.3-astra pairwise on rendered evidence boards, both orders, disagreement = tie. Identical clips count as ties.`, ''];
  const json: Record<string, unknown> = {};
  const jm = (id: string, m: keyof ClipJudge = 'combined') => mean((jc[id] ?? []).map((x) => x[m] as number));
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
  const v = val('--variant') ?? 'a';
  const [src, setting] = VARIANTS[v];
  const entries: Record<string, unknown> = {};
  for (const r of Object.values(treeIdx)) {
    if (r.set !== 'eval20' || r.variant !== src || r.error) continue;
    const run = JSON.parse(readFileSync(r.file, 'utf8'));
    entries[r.id] = { prompt: r.prompt, decision: setting ? { ...run.decision, coupling: setting } : run.decision, costUsd: 0, stats: {} };
  }
  const out = val('--out') ?? `${OUT}/decisions-${v}.json`;
  writeFileSync(out, JSON.stringify({ version: 1, recordedAt: new Date().toISOString(), models: { variant: v, coupling: setting }, tau: 0.5, entries }) + '\n');
  console.log(`wrote ${out} (${Object.keys(entries).length} entries)`);
  return out;
}

if (cmd === 'metrics') await metrics();
else if (cmd === 'judge') await judge();
else if (cmd === 'export') exportDecisions();
else if (cmd === 'scorecard') {
  // the scorecard compiles decision.coupling; the held-out model is already installed above
  const file = exportDecisions();
  const label = val('--label') ?? `coupling-${val('--variant') ?? 'a'}`;
  process.argv = [process.argv[0], 'scripts/quality-scorecard.ts', '--decisions', file, '--label', label, '--no-sheets', ...(argv.includes('--history') ? [] : ['--no-history'])];
  await import('./quality-scorecard.js');
} else console.error('usage: coupling-eval.ts metrics | judge | export | scorecard (see the header)');
if (cmd !== 'scorecard') process.exit(0);
