// Judge noise (docs/gen-bench.md "Measurement"): judge a fixed set of saved bench decisions R times each and report,
// per combined-judge part, the within-clip SD (judge noise) against the between-clip SD (real differences), ICC(1)
// and the reliability of a k-sample mean.
//
//   npx tsx scripts/judge-noise.ts collect [--out out/measure/noise] [--reps 5] [--samples 1] [--clips label:key,...]
//   npx tsx scripts/judge-noise.ts report  [--out out/measure/noise] [--samples 1]
//
// collect: compiles each decision at HEAD once, renders its sheet and board once (rendering is deterministic: the
// hashes are recorded), then makes R passes over the whole set (interleaved, so a clip's repeats are minutes apart),
// each a fresh judge call with no cache. Resumable (rows.jsonl). Paid: ~$0.0008 per clip and sample.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { openJudgeCtx, pool, readJson, type ClipJudge } from './judge-measure-lib.js';
import { reliability } from '../src/humanoid/judge/measure.js';

const argv = process.argv.slice(2);
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const OUT = val('--out') ?? 'out/measure/noise';
const S = Number(val('--samples') ?? 1);
const ROWS = `${OUT}/rows${S > 1 ? `-k${S}` : ''}.jsonl`;

/** Default set: 40 saved runs, staged / anchored / generic (bench quality8 x 2 seeds + 8 held-out 4 runs). */
function defaultClips(): string[] {
  const q8 = readJson<{ runs: { key: string }[] }>('out/bench/quality8/results.json').runs.map((r) => `quality8:${r.key}`);
  const h4 = readJson<{ runs: { key: string }[] }>('out/bench/heldout4-q8off/results.json').runs.slice(0, 8).map((r) => `heldout4-q8off:${r.key}`);
  return [...q8, ...h4];
}

interface Row extends ClipJudge { clip: string; group: string; rep: number; at: string }

async function collect() {
  mkdirSync(OUT, { recursive: true });
  const reps = Number(val('--reps') ?? 5);
  const clips = val('--clips')?.split(',') ?? defaultClips();
  const done = new Set(existsSync(ROWS) ? readFileSync(ROWS, 'utf8').trim().split('\n').filter(Boolean).map((l) => { const r = JSON.parse(l) as Row; return `${r.clip}#${r.rep}`; }) : []);
  const ctx = await openJudgeCtx(console.log);
  const items = clips.map((c) => {
    const [label, key] = c.split(':');
    const d = readJson<any>(`out/bench/${label}/decisions/${key.replace(/[^\w@-]/g, '_')}.json`);
    const run = readJson<{ runs: any[] }>(`out/bench/${label}/results.json`).runs.find((r) => r.key === key);
    const group = run?.route?.staged?.length ? 'staged' : run?.route?.anchor ? 'anchored' : 'generic';
    return { c, d, clip: ctx.compile(d), group };
  });
  let spent = 0;
  for (let rep = 0; rep < reps; rep++) {
    await pool(items, 4, async (it) => {
      if (done.has(`${it.c}#${rep}`)) return;
      try {
        const j = await ctx.judge(it.d, it.clip, { samples: S });
        spent += j.costUsd;
        appendFileSync(ROWS, JSON.stringify({ clip: it.c, group: it.group, rep, at: new Date().toISOString(), ...j } satisfies Row) + '\n');
      } catch (e) { console.log(`${it.c}#${rep} ERROR ${(e as Error).message.slice(0, 160)}`); }
    });
    console.log(`rep ${rep + 1}/${reps} done, $${spent.toFixed(4)} so far`);
  }
  await ctx.close();
}

const PARTS = ['matchesPrompt', 'videoIntent', 'videoMotion', 'moveReference', 'realism', 'tier1', 'intent', 'motion', 'combined', 'quality'] as const;
const get = (r: Row, p: (typeof PARTS)[number]): number | undefined =>
  p === 'combined' ? r.combined : p === 'quality' ? r.quality : p === 'intent' ? r.intent : p === 'motion' ? r.motion : r.parts[p];

export function noiseTable(rows: Row[], groups = ['all', 'generic', 'staged', 'anchored']) {
  const out: string[] = ['| part | group | clips | samples/clip | mean | within-clip SD | between-clip SD | ICC(1) | reliability k=2 | k=3 | k=5 |', '|---|---|---|---|---|---|---|---|---|---|---|'];
  const json: Record<string, unknown> = {};
  for (const p of PARTS) for (const g of groups) {
    const rs = rows.filter((r) => g === 'all' || r.group === g);
    const by = new Map<string, number[]>();
    for (const r of rs) { const v = get(r, p); if (v !== undefined && Number.isFinite(v)) (by.get(r.clip) ?? by.set(r.clip, []).get(r.clip)!).push(v); }
    const rel = reliability([...by.values()]);
    if (!rel.clips) continue;
    json[`${p}/${g}`] = rel;
    const f = (x: number, d = 3) => (Number.isFinite(x) ? x.toFixed(d) : '–');
    out.push(`| ${p} | ${g} | ${rel.clips} | ${f(rel.k, 1)} | ${f(rel.mean)} | ${f(rel.withinSd, 4)} | ${f(rel.betweenSd, 4)} | ${f(rel.icc1)} | ${f(rel.iccK[1])} | ${f(rel.iccK[2])} | ${f(rel.iccK[4])} |`);
  }
  return { md: out.join('\n'), json };
}

function report() {
  const rows = readFileSync(ROWS, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Row);
  const t = noiseTable(rows);
  const hashes = new Map<string, Set<string>>();
  for (const r of rows) (hashes.get(r.clip) ?? hashes.set(r.clip, new Set()).get(r.clip)!).add(`${r.clipHash}/${r.sheetHash}/${r.boardHash}`);
  const unstable = [...hashes.values()].filter((s) => s.size > 1).length;
  const cost = rows.reduce((s, r) => s + r.costUsd, 0);
  const md = [`# Judge noise (${ROWS})`, '', `${rows.length} judgments, ${hashes.size} clips, ${S} sample(s) per judgment; clips whose compile / sheet / board hash changed between repeats: ${unstable}. Judge spend $${cost.toFixed(3)}.`, '', t.md, ''].join('\n');
  writeFileSync(ROWS.replace(/\.jsonl$/, '.md'), md);
  writeFileSync(ROWS.replace(/\.jsonl$/, '.json'), JSON.stringify(t.json, null, 1));
  console.log(md);
}

const cmd = argv[0];
if (cmd === 'collect') await collect();
else if (cmd === 'report') report();
else console.log('usage: judge-noise.ts collect|report [--out dir] [--reps n] [--samples k]');
process.exit(0);
