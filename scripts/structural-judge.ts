// Before / after judging of saved runs (docs/structural.md): the clips AS SAVED (each rendered by the engine that made
// it, keys included), so a "before" run made by the previous engine is judged as the user saw it.
//   npx tsx scripts/structural-judge.ts <outDir> <before.json>:<after.json>[:label] ... [--no-astra]
// Per clip: the combined judge (docs/judges.md; held-out for the loop), Tier 1 hard fails. Per pair: astra pairwise
// (gpt-6.3-astra) on rendered evidence boards, both orders (combineOrders). Caches in <outDir>/judge-cache.json.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import { sampleTrace } from '../src/humanoid/index.js';
import { HUMANOID_HARD_CHECKS, judgeHumanoid, recommendedSampleCount } from '../src/humanoid/judge/index.js';
import { planAnchor } from '../src/humanoid/anchor/types.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const out = argv[0];
const pairs = argv.slice(1).filter((a) => !a.startsWith('--')).map((a) => { const [b, f, label] = a.split(':'); return { before: b, after: f, label: label ?? f.split('/').pop()! }; });
mkdirSync(`${out}/boards`, { recursive: true });
const hash = (x: unknown) => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 20);
const cachePath = `${out}/judge-cache.json`;
const cache: Record<string, unknown> = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : {};
const save = () => writeFileSync(cachePath, JSON.stringify(cache));
const load = (f: string) => JSON.parse(readFileSync(f, 'utf8')) as { decision: SequenceDecision; clip: HumanoidClip };

const { createCapturer } = await import('../src/humanoid/capture.js');
const { evidenceBoard } = await import('../src/humanoid/videojudge/evidence.js');
const { videoPairOnce, combineOrders, PAIR_KEYS } = await import('../src/humanoid/videojudge/judge.js');
const cap = await createCapturer();
const boards = new Map<string, Buffer>();
const sheets = new Map<string, Buffer>();
try {
  for (const p of pairs) for (const f of [p.before, p.after]) {
    const { clip } = load(f);
    if (boards.has(clip.id)) continue;
    const bp = `${out}/boards/${clip.id}.png`, sp = `${out}/boards/${clip.id}_sheet.png`;
    boards.set(clip.id, existsSync(bp) ? readFileSync(bp) : (await evidenceBoard(clip, sampleTrace(clip, Math.max(48, recommendedSampleCount(clip))), { capturer: cap })).png);
    sheets.set(clip.id, existsSync(sp) ? readFileSync(sp) : await cap.contactSheet(clip, { title: false }));
    writeFileSync(bp, boards.get(clip.id)!); writeFileSync(sp, sheets.get(clip.id)!);
  }
} finally { await cap.close(); }

async function pool<T>(xs: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < xs.length) await fn(xs[i++]); }));
}
type CJ = { combined: number; hard: string[]; parts?: Record<string, number> };
const files = [...new Set(pairs.flatMap((p) => [p.before, p.after]))];
await pool(files, 4, async (f) => {
  const { clip, decision } = load(f);
  const k = `combined:${clip.id}`;
  if (cache[k]) return;
  const anchor = planAnchor(decision.plan);
  const d = await judgeHumanoid({ clip, trace: sampleTrace(clip, recommendedSampleCount(clip)), decision, sheetPng: sheets.get(clip.id)!, ...(anchor ? { moveCard: anchor.card } : {}) }, { tier2: true, tier3: false, video: true, rewardMode: 'combined' });
  for (const e of d.errors) console.log(`  judge ${f} ${e.tier}: ${e.message}`);
  cache[k] = { combined: d.combined.score, hard: d.tier1.filter((x) => !x.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name)).map((x) => x.name) } satisfies CJ;
  save();
});
if (!argv.includes('--no-astra')) {
  await pool(pairs, 4, async (p) => {
    const A = load(p.after), B = load(p.before);
    if (A.clip.id === B.clip.id) return;
    const k = `astra:${hash([A.clip.id, B.clip.id, A.decision.prompt])}`;
    if (cache[k]) return;
    try {
      const [ab, ba] = await Promise.all([videoPairOnce(A.decision.prompt, boards.get(A.clip.id)!, boards.get(B.clip.id)!, { model: 'gpt-6.3-astra' }), videoPairOnce(A.decision.prompt, boards.get(B.clip.id)!, boards.get(A.clip.id)!, { model: 'gpt-6.3-astra' })]);
      cache[k] = { verdicts: combineOrders(ab.json, ba.json, PAIR_KEYS), costUsd: ab.costUsd + ba.costUsd };
      save();
    } catch (e) { console.log(`  astra ${p.label}: ${(e as Error).message}`); }
  });
}
// report: per pair, combined before / after, astra verdict (overall + per key)
const rows: string[] = ['| pair | combined before | combined after | astra overall | astra per criterion (a = after) | hard fails b/a |', '|---|---|---|---|---|---|'];
let w = 0, t = 0, l = 0;
const cb: number[] = [], ca: number[] = [];
for (const p of pairs) {
  const A = load(p.after), B = load(p.before);
  const ja = cache[`combined:${A.clip.id}`] as CJ | undefined, jb = cache[`combined:${B.clip.id}`] as CJ | undefined;
  const as = cache[`astra:${hash([A.clip.id, B.clip.id, A.decision.prompt])}`] as { verdicts: Record<string, string> } | undefined;
  const v = as?.verdicts.overall;
  if (v === 'a') w++; else if (v === 'b') l++; else if (v) t++;
  if (ja && jb) { cb.push(jb.combined); ca.push(ja.combined); }
  rows.push(`| ${p.label} | ${jb?.combined.toFixed(3) ?? '-'} | ${ja?.combined.toFixed(3) ?? '-'} | ${v ?? '-'} | ${as ? Object.entries(as.verdicts).filter(([k2]) => k2 !== 'overall').map(([k2, x]) => `${k2} ${x}`).join(', ') : '-'} | ${jb?.hard.length ?? '-'}/${ja?.hard.length ?? '-'} |`);
}
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
rows.push('', `astra (after vs before, both orders) W/T/L ${w}/${t}/${l}; combined mean before ${mean(cb).toFixed(3)} -> after ${mean(ca).toFixed(3)} (n=${cb.length})`);
writeFileSync(`${out}/report.md`, rows.join('\n') + '\n');
console.log(rows.join('\n'));
