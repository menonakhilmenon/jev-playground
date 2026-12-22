// Batch of UI-path runs (docs/structural.md): HumanoidService.run with the UI defaults (the same request the
// dashboard sends: decisions, System 2, script planner fast, self-correct auto, real motion auto, timeline auto), with
// the actor-critic loop off or fast, the stored refinements applied as in the server. One { decision, clip } JSON per
// seed, for structural-metrics.ts and dance-visual.ts.
//   npx tsx scripts/structural-runs.ts <outDir> [--prompt "do the gangnam style"] [--seeds 201-208] [--critic fast]
//        [--pool 3] [--tag off]
//   npx tsx scripts/structural-runs.ts <outDir> --from <run.json>... --critic fast|quality [--tag t]
//        run only the actor-critic loop (learning on) on saved decisions, e.g. runs made with an older card, to see
//        which structural edits the loop proposes and keeps
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const outDir = args[0];
if (!outDir) { console.error('usage: structural-runs.ts <outDir> [--prompt p] [--seeds a-b] [--critic fast|quality] [--pool n] [--tag t]'); process.exit(2); }
const prompt = opt('--prompt') ?? 'do the gangnam style';
const [s0, s1] = (opt('--seeds') ?? '201-208').split('-').map(Number);
const critic = opt('--critic');
const tag = opt('--tag') ?? (critic ?? 'off');
const slug = prompt.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
mkdirSync(outDir, { recursive: true });
const { HumanoidService } = await import('../src/server/humanoid.js');
// --no-protect: self-correct may replace engine-bound library poses with customs / cycles (the old behaviour, docs/custompose.md)
const UI = { mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', selfCorrect: { rounds: 2, allowReference: false, allowScript: false, ...(args.includes('--no-protect') ? { protectEngine: false } : {}) }, realMotion: 'auto', timeline: 'auto' };
const from = args.includes('--from') ? args.slice(args.indexOf('--from') + 1).filter((a) => a.endsWith('.json')) : [];
if (from.length) {
  if (!critic) { console.error('--from needs --critic fast|quality'); process.exit(2); }
  const { readFileSync } = await import('node:fs');
  let k = 0;
  await Promise.all(Array.from({ length: Number(opt('--pool') ?? 2) }, async () => {
    while (k < from.length) {
      const src = from[k++];
      const name = src.split('/').pop()!.replace(/\.json$/, '');
      const dir = mkdtempSync(join(tmpdir(), 'structural-run-'));
      const svc = new HumanoidService({ statePath: join(dir, 's.json'), benchPath: join(dir, 'b.json'), offlineJudge: true, log: (m) => { if (/failed|error|critic r|actor-critic|refinement/i.test(m)) console.log(`  [${name}] ${m}`); } });
      try {
        const { decision } = JSON.parse(readFileSync(src, 'utf8'));
        const r = await svc.actorCritic(decision, { mode: critic as 'fast' | 'quality', learn: true });
        writeFileSync(`${outDir}/${name}_${tag}.json`, JSON.stringify({ decision: r.decision, clip: r.clip, actorCritic: r.report }));
        console.log(`${name} ${tag} critic ${r.report.initial.ensemble.toFixed(3)} -> ${r.report.final.ensemble.toFixed(3)} kept: ${r.report.accepted.map((a) => a.label).join(' | ') || '-'}`);
      } catch (e) { console.log(`${name} FAILED ${(e as Error).message}`); }
      await svc.drain();
      await svc.close();
    }
  }));
  process.exit(0);
}
const seeds = Array.from({ length: s1 - s0 + 1 }, (_, i) => s0 + i);
let next = 0;
await Promise.all(Array.from({ length: Number(opt('--pool') ?? 3) }, async () => {
  while (next < seeds.length) {
    const seed = seeds[next++];
    const f = `${outDir}/${slug}_s${seed}_${tag}.json`;
    if (existsSync(f) && !args.includes('--fresh')) continue;
    const dir = mkdtempSync(join(tmpdir(), 'structural-run-'));
    const svc = new HumanoidService({ statePath: join(dir, 's.json'), benchPath: join(dir, 'b.json'), offlineJudge: true, log: (m) => { if (/failed|error|critic r|actor-critic|refinement/i.test(m)) console.log(`  [s${seed}] ${m}`); } });
    const t0 = performance.now();
    try {
      const run = await svc.run({ prompt, seed, ...UI, ...(critic ? { actorCritic: { mode: critic } } : {}) } as never);
      writeFileSync(f, JSON.stringify(run));
      const ac = (run as { actorCritic?: { initial: { ensemble: number }; final: { ensemble: number }; accepted: Array<{ label: string }> } }).actorCritic;
      console.log(`s${seed} ${tag} ${Math.round(performance.now() - t0)} ms${ac ? ` critic ${ac.initial.ensemble.toFixed(3)} -> ${ac.final.ensemble.toFixed(3)} kept: ${ac.accepted.map((a) => a.label).join(' | ') || '-'}` : ''}`);
    } catch (e) { console.log(`s${seed} FAILED ${(e as Error).message}`); }
    await svc.drain();
    await svc.close();
  }
}));
