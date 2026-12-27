// A/B and re-judge modes of the generation bench (scripts/gen-bench.ts; docs/gen-bench.md "Measurement").
//
//   --rejudge l1,l2,...   re-judge the saved decisions of these labels in ONE session (round-robin over the labels, so
//                         a drift of the judge API over time cannot land on one arm), k samples per LLM part
//                         (--samples, default 3), answers cached by request (out/bench/_judge-cache.jsonl): writes
//                         out/bench/<label>/rejudge-<tag>.json. Each label compiles with its own recorded env
//                         (meta.env) at HEAD, or from out/bench/<label>/clips-<commit>.json.gz when --clips-at <commit>
//                         names a dump (scripts/bench-clips.ts: the clips as that commit compiled them).
//   --ab-compile <label>  same decisions compiled two ways (--env-a / --env-b JSON env overrides), judged together with
//                         the cache: a clip that compiles byte-identically both ways scores identically, so only the
//                         clips the change touches move the difference.
//   --ab 'a1,a2|b1,b2'    pipeline A/B over runs: arm A's labels | arm B's labels (each label one run of the prompt
//                         set). Values from rejudge-<tag>.json when every label has one (--tag), else the bench's own
//                         judge. Two-level bootstrap over prompts and runs (judge/measure.ts pairedBootstrap).
//   --ab-run              interleaved runs: --label X --env-a '{...}' --env-b '{...}' --runs n -> X-a1, X-b1, X-a2, ...
//                         (child gen-bench processes, the same --set / --seeds / --state), then --rejudge of all and --ab.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { FileJudgeCache } from '../src/humanoid/judge/sampling.js';
import { diffBootstrap, pairedBootstrap, type AbObs } from '../src/humanoid/judge/measure.js';
import { clipFlow, summarizeFlow, type BeatFlow } from '../src/humanoid/judge/flow.js';
import { openJudgeCtx, pool, type ClipJudge } from './judge-measure-lib.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

const OUT = 'out/bench';
export const JUDGE_CACHE = `${OUT}/_judge-cache.jsonl`;
const f = (x: number, d = 3) => (Number.isFinite(x) ? x.toFixed(d) : '–');
const sgn = (x: number, d = 3) => (Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${x.toFixed(d)}` : '–');

interface LabelRun { key: string; id: string; seed: number; expect: string; route?: { staged: string[]; anchor?: string }; quality?: number; judge?: { parts: Record<string, number>; matchesPrompt?: number; realismV2Logit?: number; hardFails: string[]; softFails: string[]; tier1Pass: number; tier1N: number } }
interface LabelFile { meta: { git?: string; env?: Record<string, string>; at?: string }; runs: LabelRun[] }
export interface RejudgeRun extends ClipJudge { key: string; id: string; seed: number; group: string; reproduced?: boolean; realismLogitV2?: number }
export interface RejudgeFile { meta: { at: string; git: string; samples: number; realism: string; clipsAt?: string; labels: string[] }; runs: RejudgeRun[] }

const loadLabel = (l: string) => JSON.parse(readFileSync(`${OUT}/${l}/results.json`, 'utf8')) as LabelFile;
const decisionPath = (l: string, key: string) => `${OUT}/${l}/decisions/${key.replace(/[^\w@-]/g, '_')}.json`;
const groupOf = (r: LabelRun) => (r.route?.staged?.length ? 'staged' : r.route?.anchor ? 'anchored' : 'generic');
/** Env keys that change the compile (the rest, e.g. HUMANOID_PROMPT_CRITIC, only change generation). */
const compileEnv = (env: Record<string, string> | undefined) => Object.fromEntries(Object.entries(env ?? {}).filter(([k]) => /^HUMANOID_|^REAL_MOTION$|^TIMELINE$/.test(k)));

export function withEnv<T>(env: Record<string, string>, fn: () => T): T {
  const old: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) { old[k] = process.env[k]; process.env[k] = v; }
  try { return fn(); } finally { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}

function gitShort(): string {
  try { return spawnSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim(); } catch { return '?'; }
}

/** Re-judge labels in one session, round-robin. */
export async function rejudge(labels: string[], opts: { samples: number; tag: string; clipsAt?: string; only?: string[]; concurrency?: number }) {
  const { judgeRealismV2, defaultRealismV2Variant } = await import('../src/humanoid/realism/v2.js');
  const ctx = await openJudgeCtx(console.log);
  const cache = new FileJudgeCache(JUDGE_CACHE);
  const files = labels.map(loadLabel);
  const dumps = labels.map((l) => {
    const p = opts.clipsAt ? `${OUT}/${l}/clips-${opts.clipsAt}.json.gz` : undefined;
    return p && existsSync(p) ? (JSON.parse(gunzipSync(readFileSync(p)).toString('utf8')) as Record<string, HumanoidClip>) : undefined;
  });
  const outs: RejudgeFile[] = labels.map((l, i) => {
    const p = `${OUT}/${l}/rejudge-${opts.tag}.json`;
    const prev = existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as RejudgeFile) : undefined;
    return { meta: { at: new Date().toISOString(), git: gitShort(), samples: opts.samples, realism: defaultRealismV2Variant(), ...(dumps[i] ? { clipsAt: opts.clipsAt } : {}), labels }, runs: prev?.meta.samples === opts.samples ? prev.runs : [] };
  });
  const queues = files.map((fl, i) => fl.runs.filter((r) => existsSync(decisionPath(labels[i], r.key)) && (!opts.only || opts.only.includes(r.id))));
  // round-robin order over the labels (a drift of the judge over the session spreads over every arm), then a pool
  const order: Array<[number, LabelRun]> = [];
  const longest = Math.max(0, ...queues.map((q) => q.length));
  for (let k = 0; k < longest; k++) queues.forEach((q, i) => { if (q[k] && !outs[i].runs.some((x) => x.key === q[k].key)) order.push([i, q[k]]); });
  let spent = 0, n = 0;
  const save = () => outs.forEach((o, i) => writeFileSync(`${OUT}/${labels[i]}/rejudge-${opts.tag}.json`, JSON.stringify(o)));
  await pool(order, opts.concurrency ?? 4, async ([i, r]) => {
    try {
      const d = JSON.parse(readFileSync(decisionPath(labels[i], r.key), 'utf8')) as SequenceDecision;
      const clip = dumps[i]?.[r.key] ?? withEnv(compileEnv(files[i].meta.env), () => ctx.compile(d));
      const j = await ctx.judge(d, clip, { samples: opts.samples, cache });
      let lv2: number | undefined;
      try { lv2 = judgeRealismV2(clip, undefined, { variant: 'v2' }).logit; } catch { /* short */ }
      const stored = r.judge?.realismV2Logit;
      spent += j.costUsd; n++;
      outs[i].runs.push({ ...j, key: r.key, id: r.id, seed: r.seed, group: groupOf(r), realismLogitV2: lv2, ...(stored !== undefined && lv2 !== undefined ? { reproduced: Math.abs(stored - lv2) < 1e-6 } : {}) });
    } catch (e) { console.log(`  ${labels[i]}:${r.key} ERROR ${(e as Error).message.slice(0, 160)}`); }
    if (n % 40 === 0) { save(); console.log(`[rejudge] ${n}/${order.length} clips, $${spent.toFixed(4)} (cache ${cache.size} answers)`); }
  });
  save();
  await ctx.close();
  for (let i = 0; i < labels.length; i++) {
    const rs = outs[i].runs;
    const rep = rs.filter((r) => r.reproduced !== undefined);
    console.log(`${labels[i]}: ${rs.length} runs, quality ${f(mean(rs.map((r) => r.quality)))}, bench judge ${f(mean(files[i].runs.filter((r) => rs.some((x) => x.key === r.key)).map((r) => r.quality ?? NaN)))}; compile reproduced the run's clip on ${rep.filter((r) => r.reproduced).length}/${rep.length}`);
  }
  return { spent };
}

const mean = (xs: number[]) => { const v = xs.filter(Number.isFinite); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN; };

/** Same decisions compiled two ways, judged together. */
export async function abCompile(labels: string[], envA: Record<string, string>, envB: Record<string, string>, opts: { samples: number; only?: string[]; groups?: string[]; pairwise?: string; maxPairs?: number; flow?: boolean }) {
  const flows: { a: { full: BeatFlow; noidle: BeatFlow }[]; b: { full: BeatFlow; noidle: BeatFlow }[] } = { a: [], b: [] };
  const ctx = await openJudgeCtx(console.log);
  const cache = new FileJudgeCache(JUDGE_CACHE);
  const obs: Record<string, AbObs[]> = {};
  const push = (m: string, prompt: string, arm: 'a' | 'b', run: string, value: number | undefined) => { if (value !== undefined && Number.isFinite(value)) (obs[m] ??= []).push({ prompt, arm, run, value }); };
  let same = 0, total = 0, spent = 0, pairs = 0;
  const diffs: Record<string, Array<{ prompt: string; diff: number }>> = {};
  const rowsOut: Array<{ label: string; key: string; a: ClipJudge; b: ClipJudge }> = [];
  const pw: Record<string, { b: number; a: number; tie: number }> = {};
  for (const l of labels) {
    const fl = loadLabel(l);
    for (const r of fl.runs) {
      if (opts.only && !opts.only.includes(r.id)) continue;
      if (opts.groups && !opts.groups.includes(groupOf(r))) continue;
      if (!existsSync(decisionPath(l, r.key))) continue;
      const d = JSON.parse(readFileSync(decisionPath(l, r.key), 'utf8')) as SequenceDecision;
      try {
        const base = compileEnv(fl.meta.env);
        const ca = withEnv({ ...base, ...envA }, () => ctx.compile(d));
        const cb = withEnv({ ...base, ...envB }, () => ctx.compile(d));
        const [ja, jb] = await Promise.all([ctx.judge(d, ca, { samples: opts.samples, cache }), ctx.judge(d, cb, { samples: opts.samples, cache })]);
        total++; if (ja.clipHash === jb.clipHash) same++;
        // flow metrics (docs/gen-bench.md "Flow"): generic clips, both arms (identical clips measure identically)
        if (opts.flow && groupOf(r) === 'generic') for (const [arm, c] of [['a', ca], ['b', cb]] as const) { try { flows[arm].push({ full: clipFlow(c, 'full'), noidle: clipFlow(c, 'noidle') }); } catch { /* too short */ } }
        rowsOut.push({ label: l, key: r.key, a: ja, b: jb });
        const val = (j: ClipJudge, m: string) => (m === 'quality' ? j.quality : m === 'hard' ? (j.hardFails.length ? 1 : 0) : m === 'softFails' ? j.softFails.length : j.parts[m]);
        for (const m of ['quality', 'matchesPrompt', 'videoIntent', 'videoMotion', 'realism', 'tier1', 'hard', 'softFails']) {
          const x = val(ja, m), y = val(jb, m);
          if (x !== undefined && y !== undefined) (diffs[m] ??= []).push({ prompt: r.id, diff: y - x });
        }
        spent += ja.costUsd + jb.costUsd;
        const run = `${l}:${r.seed}`;
        if (opts.pairwise && ja.clipHash !== jb.clipHash && pairs < (opts.maxPairs ?? 40)) {
          pairs++;
          const pr = await ctx.pairwise(d.prompt, ca, cb, { model: opts.pairwise, cache });
          spent += pr.costUsd;
          for (const [q, v] of Object.entries(pr.verdicts)) { const e = (pw[q] ??= { b: 0, a: 0, tie: 0 }); e[v === 'tie' ? 'tie' : v]++; }
        }
        for (const [arm, j] of [['a', ja], ['b', jb]] as const) {
          push('quality', r.id, arm, run, j.quality);
          for (const p of ['matchesPrompt', 'videoIntent', 'videoMotion', 'realism', 'tier1', 'moveReference']) push(p, r.id, arm, run, j.parts[p]);
          push('hard', r.id, arm, run, j.hardFails.length ? 1 : 0);
          push('softFails', r.id, arm, run, j.softFails.length);
        }
      } catch (e) { console.log(`  ${l}:${r.key} ERROR ${(e as Error).message.slice(0, 160)}`); }
    }
  }
  await ctx.close();
  console.log(`\nA/B compile: ${total} runs, ${same} compile byte-identically both ways (their difference is exactly 0); judge spend $${spent.toFixed(4)} (k = ${opts.samples})`);
  console.log(abTable(obs));
  console.log('\nmatched pairs (same decision both ways; prompts, then the pairs within a prompt, resampled):\n' + diffTable(diffs));
  writeFileSync(`${OUT}/${labels[0]}/abc-${Date.now().toString(36)}.json`, JSON.stringify({ envA, envB, samples: opts.samples, labels, rows: rowsOut, pairwise: pw }));
  if (opts.flow && flows.a.length) console.log('\n' + flowReport(flows));
  if (pairs) console.log(`\nblind pairwise (${opts.pairwise}, rendered boards, both orders; ${pairs} changed clips), B / A / tie:\n` + Object.entries(pw).map(([q, e]) => `  ${q}: ${e.b} / ${e.a} / ${e.tie}`).join('\n'));
  return { obs, same, total, spent };
}

/** The flow metrics of both arms (generic clips): idle off and every layer. */
export function flowReport(flows: Record<'a' | 'b', { full: BeatFlow; noidle: BeatFlow }[]>): string {
  const L = [`flow metrics (generic clips, ${flows.a.length} per arm; docs/gen-bench.md "Flow"):`, '| arm | layers | boundary dip p50 | full stops | trough p50 ms | deep minima /s | still frames | acc at keys | acc p99 | PJ p50 | AUJ p50 |', '|---|---|---|---|---|---|---|---|---|---|---|'];
  for (const arm of ['a', 'b'] as const) for (const m of ['noidle', 'full'] as const) {
    const x = summarizeFlow(flows[arm].map((r) => r[m]));
    L.push(`| ${arm.toUpperCase()} | ${m === 'full' ? 'all' : 'idle off'} | ${f(x.dipP50, 2)} | ${f(x.stopShare, 2)} | ${f(x.troughP50, 0)} | ${f(x.deepPerS)} | ${f(x.still, 2)} | ${f(x.accKeyRatio, 2)} | ${f(x.accP99, 1)} | ${f(x.pjP50, 0)} | ${f(x.aujP50, 1)} |`);
  }
  return L.join('\n');
}

/** Markdown table of matched-pair bootstrap intervals (B - A per pair). */
export function diffTable(diffs: Record<string, Array<{ prompt: string; diff: number }>>): string {
  const L = ['| metric | B - A | bootstrap se | 95% interval | naive se | prompts | pairs changed | P(B > A) |', '|---|---|---|---|---|---|---|---|'];
  for (const [m, d] of Object.entries(diffs)) {
    const b = diffBootstrap(d);
    L.push(`| ${m} | ${sgn(b.diff)} | ${f(b.se)} | ${sgn(b.lo)} .. ${sgn(b.hi)} | ${f(b.naiveSe)} | ${b.prompts} | ${d.filter((x) => Math.abs(x.diff) > 1e-12).length}/${d.length} | ${f(b.pUp, 2)} |`);
  }
  return L.join('\n');
}

/** Markdown table of per-metric bootstrap intervals (B - A). */
export function abTable(obs: Record<string, AbObs[]>): string {
  const L = ['| metric | A | B | B - A | bootstrap se | 95% interval | naive se | prompts | P(B > A) |', '|---|---|---|---|---|---|---|---|---|'];
  for (const [m, o] of Object.entries(obs)) {
    const b = pairedBootstrap(o);
    L.push(`| ${m} | ${f(mean(o.filter((x) => x.arm === 'a').map((x) => x.value)))} | ${f(mean(o.filter((x) => x.arm === 'b').map((x) => x.value)))} | ${sgn(b.diff)} | ${f(b.se)} | ${sgn(b.lo)} .. ${sgn(b.hi)} | ${f(b.naiveSe)} | ${b.prompts} | ${f(b.pUp, 2)} |`);
  }
  return L.join('\n');
}

/** Observations of an arm set: per label (run) and prompt x seed. */
export function armObs(armA: string[], armB: string[], tag?: string, filter?: { groups?: string[] }): { obs: Record<string, AbObs[]>; source: string } {
  const useRejudge = !!tag && [...armA, ...armB].every((l) => existsSync(`${OUT}/${l}/rejudge-${tag}.json`));
  const obs: Record<string, AbObs[]> = {};
  const push = (m: string, prompt: string, arm: 'a' | 'b', run: string, value: number | undefined) => { if (value !== undefined && Number.isFinite(value)) (obs[m] ??= []).push({ prompt, arm, run, value }); };
  for (const [arm, labels] of [['a', armA], ['b', armB]] as const) {
    for (const l of labels) {
      const fl = loadLabel(l);
      const rj = useRejudge ? (JSON.parse(readFileSync(`${OUT}/${l}/rejudge-${tag}.json`, 'utf8')) as RejudgeFile) : undefined;
      for (const r of fl.runs) {
        if (filter?.groups && !filter.groups.includes(groupOf(r))) continue;
        const run = `${l}:${r.seed}`;
        if (rj) {
          const x = rj.runs.find((y) => y.key === r.key);
          if (!x) continue;
          push('quality', r.id, arm, run, x.quality);
          for (const p of ['matchesPrompt', 'videoIntent', 'videoMotion', 'realism', 'tier1']) push(p, r.id, arm, run, x.parts[p]);
          push('hard', r.id, arm, run, x.hardFails.length ? 1 : 0);
        } else if (r.judge) {
          push('quality', r.id, arm, run, r.quality);
          for (const p of ['matchesPrompt', 'videoIntent', 'videoMotion', 'realism', 'tier1']) push(p, r.id, arm, run, r.judge.parts[p]);
          push('hard', r.id, arm, run, r.judge.hardFails.length ? 1 : 0);
        }
      }
    }
  }
  return { obs, source: useRejudge ? `rejudge-${tag}` : 'bench judge (as run)' };
}

export function abReport(spec: string, tag?: string, groups?: string[]): string {
  const [a, b] = spec.split('|').map((s) => s.split(',').filter(Boolean));
  const { obs, source } = armObs(a, b, tag, groups ? { groups } : undefined);
  const head = `A = ${a.join(', ')}  |  B = ${b.join(', ')}  (${source}${groups ? `, ${groups.join('+')} runs` : ''})`;
  const L = [head, '', abTable(obs)];
  // same-arm noise floor: each arm split into its own runs (first label vs the rest), when an arm has >= 2 runs
  for (const [name, arm] of [['A', a], ['B', b]] as const) {
    if (arm.length < 2) continue;
    const half = Math.ceil(arm.length / 2);
    const nf = armObs(arm.slice(0, half), arm.slice(half), tag, groups ? { groups } : undefined).obs.quality ?? [];
    const bs = pairedBootstrap(nf);
    L.push('', `noise floor, arm ${name} against itself (${arm.slice(0, half).join(',')} vs ${arm.slice(half).join(',')}): quality ${sgn(bs.diff)} +- ${f(bs.se)} (naive se ${f(bs.naiveSe)})`);
  }
  return L.join('\n');
}

/** Interleaved pipeline A/B: child gen-bench runs a1, b1, a2, b2, ... then one re-judge session and the report. */
export async function abRun(label: string, envA: Record<string, string>, envB: Record<string, string>, runs: number, passArgs: string[], samples: number) {
  const labels: { a: string[]; b: string[] } = { a: [], b: [] };
  const args = [...passArgs];
  for (let i = 1; i <= runs; i++) {
    for (const [arm, env] of [['a', envA], ['b', envB]] as const) {
      const l = `${label}-${arm}${i}`;
      labels[arm].push(l);
      if (existsSync(`${OUT}/${l}/results.json`) && !passArgs.includes('--fresh')) { console.log(`[ab-run] ${l}: exists, resuming`); }
      console.log(`[ab-run] ${l} env ${JSON.stringify(env)}`);
      const r = spawnSync('npx', ['tsx', 'scripts/gen-bench.ts', '--label', l, ...args], { stdio: 'inherit', env: { ...process.env, ...env } });
      if (r.status !== 0) throw new Error(`gen-bench ${l} exited ${r.status}`);
      // every run starts from the same learner state: the first run's snapshot unless --state was given
      if (!args.includes('--state')) args.push('--state', `${OUT}/${l}/state-start.json`);
    }
  }
  await rejudge([...labels.a, ...labels.b], { samples, tag: 'ab' });
  const rep = abReport(`${labels.a.join(',')}|${labels.b.join(',')}`, 'ab');
  writeFileSync(`${OUT}/${label}-ab.md`, rep + '\n');
  console.log(rep);
}
