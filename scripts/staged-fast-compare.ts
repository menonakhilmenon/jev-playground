// The staged fast path against the old full pipeline (docs/staged-fast.md), live through the UI's path: one prompt per
// whole-clip staged module (and per module on handtool.ts's run), each seed run twice through HumanoidService.run with
// the UI's default request, once with stagedFast: false (the old path: anchor detection, script writer, Decisions,
// escalation, self-correct) and once on the fast path; the background judge scores both.
//   npx tsx scripts/staged-fast-compare.ts [--label compare] [--seeds 8801,8802] [--only id,id] [--state <state.json>]
//   npx tsx scripts/staged-fast-compare.ts --report [--label compare]
// Output: out/stagedfast/<label>/results.json (resumable), runs/<id>@<seed>_<arm>.json ({ prompt, decision, clip }, for
// scripts/run-sheet.ts), summary.md. The learner state starts from a temp copy (the live server's is never written).
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const has = (f: string) => argv.includes(f);
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };

export const COMPARE_PROMPTS: { id: string; prompt: string }[] = [
  { id: 'swim', prompt: 'swim freestyle' }, { id: 'moonwalk', prompt: 'do the moonwalk' }, { id: 'macarena', prompt: 'do the macarena' },
  { id: 'juggle', prompt: 'juggle three balls' }, { id: 'bowling', prompt: 'go bowling' }, { id: 'climb', prompt: 'rock climb up a wall' },
  { id: 'dab', prompt: 'do the dab' }, { id: 'lunges', prompt: 'do lunges' }, { id: 'hop', prompt: 'hop on one foot' },
  { id: 'archery', prompt: 'shoot a bow and arrow' }, { id: 'homerun', prompt: 'hit a home run' }, { id: 'spike', prompt: 'spike a volleyball' },
  { id: 'door', prompt: 'open a door and walk through' }, { id: 'dribble', prompt: 'dribble a basketball' }, { id: 'highfive', prompt: 'high five' },
  { id: 'pushups', prompt: 'do push-ups' }, { id: 'drink', prompt: 'drink from a cup' }, { id: 'dishes', prompt: 'wash the dishes' },
  { id: 'march', prompt: 'march like a soldier' }, { id: 'pray', prompt: 'kneel and pray' }, { id: 'selfie', prompt: 'take a selfie' },
  { id: 'vacuum', prompt: 'vacuum the floor' }, { id: 'chop', prompt: 'chop vegetables' }, { id: 'dog', prompt: 'walk a dog on a leash' },
  { id: 'tightrope', prompt: 'walk on a tightrope' }, { id: 'kite', prompt: 'fly a kite' }, { id: 'pancake', prompt: 'flip pancakes in a frying pan' },
  { id: 'skate', prompt: 'ride a skateboard' }, { id: 'bike', prompt: 'ride a bicycle' }, { id: 'car', prompt: 'drive a car' },
  { id: 'sneeze', prompt: 'sneeze' }, { id: 'magic', prompt: 'do a magic trick' }, { id: 'makeup', prompt: 'put on makeup' },
  { id: 'carlton', prompt: 'do the carlton' },
];
const UI = { mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', selfCorrect: { rounds: 2, allowReference: false, allowScript: false }, realMotion: 'auto', timeline: 'auto' } as const;
const HARD = new Set(['floor_penetration', 'limb_through_body', 'bone_length_stability', 'anatomically_impossible']);

interface Rec {
  key: string; id: string; prompt: string; seed: number; arm: 'old' | 'fast'; error?: string;
  runMs?: number; judgeMs?: number; costUsd?: number; judgeUsd?: number; module?: string; fast?: string; durationMs?: number;
  hardFails?: string[]; softFails?: string[]; tier1Pass?: number; tier1N?: number; combined?: number; matchesPrompt?: number; quality?: number;
}

const label = val('--label') ?? 'compare';
const dir = `out/stagedfast/${label}`;
const resultsPath = `${dir}/results.json`;
const f = (x: number | undefined, d = 3) => (x === undefined || !Number.isFinite(x) ? '–' : x.toFixed(d));
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const pct = (xs: number[], p: number) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

function summary(recs: Rec[]): string {
  const ok = recs.filter((r) => !r.error && r.combined !== undefined);
  const L: string[] = [`# Staged fast path vs the old path: ${label}`, '', `${new Date().toISOString()} · ${ok.length}/${recs.length} runs judged`, ''];
  L.push('| arm | runs | run p50 s | run mean s | judge p50 s | $ run | $ run+judge | hard-fail runs | Tier 1 pass | combined | quality |', '|---|---|---|---|---|---|---|---|---|---|---|');
  for (const arm of ['old', 'fast'] as const) {
    const g = ok.filter((r) => r.arm === arm);
    L.push(`| ${arm} | ${g.length} | ${f(pct(g.map((r) => r.runMs! / 1000), 0.5), 1)} | ${f(mean(g.map((r) => r.runMs! / 1000)), 1)} | ${f(pct(g.map((r) => r.judgeMs! / 1000), 0.5), 1)} | ${f(mean(g.map((r) => r.costUsd!)), 4)} | ${f(mean(g.map((r) => r.costUsd! + r.judgeUsd!)), 4)} | ${g.filter((r) => r.hardFails!.length).length} | ${f(mean(g.map((r) => r.tier1Pass! / r.tier1N!)), 3)} | ${f(mean(g.map((r) => r.combined!)), 3)} | ${f(mean(g.map((r) => r.quality!)), 3)} |`);
  }
  // paired
  const pairs = ok.filter((r) => r.arm === 'fast').map((r) => [ok.find((o) => o.arm === 'old' && o.id === r.id && o.seed === r.seed), r] as const).filter((p): p is [Rec, Rec] => !!p[0]);
  const dq = pairs.map(([o, n]) => n.quality! - o.quality!);
  const byPrompt = [...new Set(pairs.map(([o]) => o.id))].map((id) => mean(pairs.filter(([o]) => o.id === id).map(([o, n]) => n.quality! - o.quality!)));
  const se = (xs: number[]) => Math.sqrt(mean(xs.map((x) => (x - mean(xs)) ** 2)) / Math.max(1, xs.length - 1));
  L.push('', `Paired quality (fast - old): ${f(mean(dq))} ± ${f(se(byPrompt))} (se over ${byPrompt.length} prompt means, ${pairs.length} pairs); duration diff mean ${f(mean(pairs.map(([o, n]) => 100 * (n.durationMs! / o.durationMs! - 1))), 1)}%`, '');
  L.push('| id | prompt | seed | module old / fast | clip s old → fast (diff) | run s old → fast | $ old → fast | hard old / fast | soft fails old / fast | Tier 1 old / fast | matches old / fast | combined old → fast |', '|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const [o, n] of pairs) {
    L.push(`| ${o.id} | ${o.prompt} | ${o.seed} | ${o.module ?? '–'} / ${n.module ?? '–'}${n.fast ? '' : ' (not fast!)'} | ${f(o.durationMs! / 1000, 2)} → ${f(n.durationMs! / 1000, 2)} (${f(100 * (n.durationMs! / o.durationMs! - 1), 1)}%) | ${f(o.runMs! / 1000, 1)} → ${f(n.runMs! / 1000, 1)} | ${f(o.costUsd!, 4)} → ${f(n.costUsd!, 4)} | ${o.hardFails!.length} / ${n.hardFails!.length} | ${o.softFails!.join(',') || '–'} / ${n.softFails!.join(',') || '–'} | ${o.tier1Pass}/${o.tier1N} / ${n.tier1Pass}/${n.tier1N} | ${f(o.matchesPrompt, 2)} / ${f(n.matchesPrompt, 2)} | ${f(o.combined)} → ${f(n.combined)} |`);
  }
  return L.join('\n') + '\n';
}

async function main() {
  mkdirSync(`${dir}/runs`, { recursive: true });
  const prev: { runs: Rec[] } = existsSync(resultsPath) ? JSON.parse(readFileSync(resultsPath, 'utf8')) : { runs: [] };
  const runs = prev.runs.filter((r) => !r.error);
  if (has('--report')) { writeFileSync(`${dir}/summary.md`, summary(runs)); console.log(`wrote ${dir}/summary.md`); return; }
  const seeds = (val('--seeds') ?? '8801,8802').split(',').map(Number);
  // --old-from <label>: reuse that label's old-path runs (the old path did not change) and run the fast arm only
  const oldFrom = val('--old-from');
  if (oldFrom && !runs.some((r) => r.arm === 'old')) {
    const src = JSON.parse(readFileSync(`out/stagedfast/${oldFrom}/results.json`, 'utf8')) as { runs: Rec[] };
    runs.push(...src.runs.filter((r) => r.arm === 'old' && !r.error));
  }
  const only = val('--only')?.split(',');
  const stateStart = `${dir}/state-start.json`;
  if (!existsSync(stateStart)) { const src = val('--state') ?? 'out/bench/baseline/state-start.json'; if (existsSync(src)) copyFileSync(src, stateStart); else writeFileSync(stateStart, '{}'); }
  const work = mkdtempSync(join(tmpdir(), 'staged-fast-'));
  copyFileSync(stateStart, join(work, 'state.json'));
  const { HumanoidService } = await import('../src/server/humanoid.js');
  const { clearDetectCache } = await import('../src/humanoid/anchor/detect.js');
  const S = HumanoidService.prototype as any;
  let lastJudge: any;
  const jl = S.judgeAndLearn;
  S.judgeAndLearn = function (this: unknown, ...a: unknown[]) { return (jl.apply(this, a) as Promise<unknown>).then((r) => { lastJudge = r; return r; }); };
  const svc = new HumanoidService({ statePath: join(work, 'state.json'), benchPath: join(work, 'bench.json'), sheetDir: `${dir}/sheets`, log: (m) => { if (/failed|error|WARN/i.test(m)) console.log(`  [svc] ${m}`); } });
  await (svc as any).getCapturer?.();
  const STAGED = ['ball', 'board', 'chore', 'door', 'fencebowl', 'fishbow', 'floorwall', 'flow', 'greet', 'gym', 'handtool', 'hop', 'jugyoga', 'march', 'mlb', 'phone', 'pray', 'react', 'swim', 'swing', 'table'];
  const items = COMPARE_PROMPTS.filter((p) => !only || only.includes(p.id)).flatMap((p) => seeds.flatMap((seed) => (['old', 'fast'] as const).map((arm) => ({ ...p, seed, arm, key: `${p.id}@${seed}_${arm}` }))));
  let n = 0;
  for (const it of items) {
    n++;
    if (runs.some((r) => r.key === it.key)) continue;
    clearDetectCache();
    lastJudge = undefined;
    const rec: Rec = { key: it.key, id: it.id, prompt: it.prompt, seed: it.seed, arm: it.arm };
    const t0 = performance.now();
    let run: any;
    try { run = await svc.run({ prompt: it.prompt, seed: it.seed, ...UI, stagedFast: it.arm === 'fast' } as never); } catch (e) { rec.error = (e as Error).message; }
    const t1 = performance.now();
    await svc.drain();
    const t2 = performance.now();
    if (run) {
      const d = run.decision, clip = run.clip as Record<string, unknown> & { durationMs: number };
      writeFileSync(`${dir}/runs/${it.key}.json`, JSON.stringify({ prompt: it.prompt, decision: d, clip }));
      const j = lastJudge;
      Object.assign(rec, {
        runMs: t1 - t0, judgeMs: t2 - t1, durationMs: clip.durationMs,
        costUsd: (d.plan.costUsd ?? 0) + (d.costUsd ?? 0) + (run.selfCorrect?.costUsd ?? 0), judgeUsd: j?.costUsd ?? 0,
        module: STAGED.filter((k) => Array.isArray(clip[k]) && (clip[k] as unknown[]).length).join('+') || undefined,
        ...(d.raw?.staged ? { fast: d.raw.staged.module } : {}),
      });
      if (j) {
        rec.hardFails = j.tier1.filter((c: any) => !c.pass && HARD.has(c.name)).map((c: any) => c.name);
        rec.softFails = j.tier1.filter((c: any) => !c.pass && !HARD.has(c.name)).map((c: any) => c.name);
        rec.tier1Pass = j.tier1.filter((c: any) => c.pass).length; rec.tier1N = j.tier1.length;
        rec.combined = j.combined.score; rec.matchesPrompt = j.tier2?.find((r: any) => r.name === 'matches_prompt')?.probability;
        rec.quality = rec.combined! * (rec.hardFails!.length ? 0.5 : 1);
      }
    }
    runs.push(rec);
    writeFileSync(resultsPath, JSON.stringify({ runs }, null, 1));
    writeFileSync(`${dir}/summary.md`, summary(runs));
    console.log(`[${n}/${items.length}] ${it.key.padEnd(24)} ${rec.error ? `ERROR ${rec.error.slice(0, 80)}` : `${f(rec.runMs! / 1000, 1)} s $${f(rec.costUsd, 4)} ${rec.module ?? 'generic'}${rec.fast ? ' (fast)' : ''} ${f(rec.durationMs! / 1000, 2)} s clip q=${f(rec.quality)} hard=${rec.hardFails?.length ?? '?'} soft=${rec.softFails?.join(',') || '-'}`}`);
  }
  await svc.close();
  console.log(`wrote ${resultsPath} and ${dir}/summary.md`);
}
await main();
