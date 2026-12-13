// One prompt through HumanoidService (in-process, UI defaults) -> a saved run ({ decision, clip }) for inspection.
//   npx tsx scripts/critic-run.ts "<prompt>" <out.json> [--seed n] [--critic fast|quality]
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const [prompt, out] = args;
const { HumanoidService } = await import('../src/server/humanoid.js');
const dir = mkdtempSync(join(tmpdir(), 'critic-run-'));
const svc = new HumanoidService({ statePath: join(dir, 's.json'), benchPath: join(dir, 'b.json'), offlineJudge: true, log: (m) => console.log(`[svc] ${m}`) });
const t0 = performance.now();
const critic = opt('--critic');
const run = await svc.run({ prompt, mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', selfCorrect: { rounds: 2, allowReference: false, allowScript: false }, realMotion: 'auto', timeline: 'auto', ...(opt('--seed') ? { seed: Number(opt('--seed')) } : {}), ...(critic ? { actorCritic: { mode: critic } } : {}) } as never);
console.log(`run ${Math.round(performance.now() - t0)} ms`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(run));
await svc.drain();
await svc.close();
