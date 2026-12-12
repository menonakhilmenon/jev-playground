// Seed-averaged scorecard (offline): the idle layer is seeded by the clip id, so ANY change to a clip (even one that
// leaves its keys alone) re-rolls the idle noise, and per-prompt realism moves by up to +-0.07 from that alone
// (measured on the personality ablations). With --idle-salt the seed is hashed from the PROMPT id + salt, so two
// variants share the same idle noise per seed (common random numbers). This runs scripts/quality-scorecard.ts N times with --idle-salt 0..N-1 and
// reports the mean (and std over seeds) of the headline and each component, so small engine changes can be compared.
// Usage: npx tsx scripts/scorecard-seeds.ts <label> [--seeds 8] [any scorecard flags, e.g. --decisions f --layers-off x]
// Writes out/quality/<label>-seeds.json.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const label = argv[0];
if (!label || label.startsWith('--')) throw new Error('usage: scorecard-seeds.ts <label> [--seeds N] [scorecard flags]');
const si = argv.indexOf('--seeds');
const N = si >= 0 ? Number(argv[si + 1]) : 8;
const pass = argv.slice(1).filter((_, i, a) => !(a[i] === '--seeds' || a[i - 1] === '--seeds'));
type Card = { headline: number; components: Record<string, number>; prompts: { id: string; headline: number }[]; summary?: Record<string, unknown> };
const run = (k: number) => new Promise<void>((res, rej) => {
  const c = spawn('npx', ['tsx', 'scripts/quality-scorecard.ts', '--label', `${label}-s${k}`, '--no-history', '--no-sheets', '--idle-salt', String(k), ...pass], { stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  c.stderr.on('data', (d) => (err += d));
  c.on('exit', (code) => (code === 0 ? res() : rej(new Error(err.slice(-2000)))));
});
const PAR = 4;
for (let k = 0; k < N; k += PAR) await Promise.all(Array.from({ length: Math.min(PAR, N - k) }, (_, i) => run(k + i)));
const cards: Card[] = Array.from({ length: N }, (_, k) => JSON.parse(readFileSync(`out/quality/${label}-s${k}.json`, 'utf8')));
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const std = (xs: number[]) => Math.sqrt(mean(xs.map((x) => (x - mean(xs)) ** 2)));
const out = {
  label, seeds: N, flags: pass,
  headline: mean(cards.map((c) => c.headline)), headlineStd: std(cards.map((c) => c.headline)),
  components: Object.fromEntries(Object.keys(cards[0].components).map((k) => [k, mean(cards.map((c) => c.components[k]))])),
  prompts: Object.fromEntries(cards[0].prompts.map((p) => [p.id, mean(cards.map((c) => c.prompts.find((q) => q.id === p.id)!.headline))])),
};
writeFileSync(`out/quality/${label}-seeds.json`, JSON.stringify(out, null, 1));
console.log(`${label}: realism ${out.headline.toFixed(4)} (std over ${N} idle seeds ${out.headlineStd.toFixed(4)}) | ` + Object.entries(out.components).map(([k, v]) => `${k} ${v.toFixed(3)}`).join(' '));
