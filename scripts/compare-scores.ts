// Scores real / before / after clips for the comparison video: realism judge (tree) + per-prompt scorecard headline.
// Usage: npx tsx scripts/compare-scores.ts <ids> <before-dir> <after-dir> <out.json> [before-label=baseline] [after-label=timing]
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { judgeRealism } from '../src/humanoid/realism/index.js';
import type { HumanoidClip } from '../src/humanoid/types.js';

const [ids, beforeDir, afterDir, out, beforeLabel = 'baseline', afterLabel = 'timing'] = process.argv.slice(2);
const load = (p: string) => { const j = JSON.parse(readFileSync(p, 'utf8')); return (j.clip ?? j) as HumanoidClip; };
const card = (label: string) => new Map((JSON.parse(readFileSync(`out/quality/${label}.json`, 'utf8')).prompts as { id: string; headline: number }[]).map((p) => [p.id, p.headline]));
const base = card(beforeLabel), now = card(afterLabel);
const rows = ids.split(',').map((id) => {
  const r = (c: HumanoidClip) => { const j = judgeRealism(c); return { score: j.score, logit: j.logit, why: (j.explanations ?? []).slice(0, 2).map((e: unknown) => typeof e === 'string' ? e : (e as { text?: string }).text ?? JSON.stringify(e)) }; };
  return { id, real: r(load(`out/mocap/clips/${id}.json`)), before: { ...r(load(join(beforeDir, `${id}.json`))), card: base.get(id) }, after: { ...r(load(join(afterDir, `${id}.json`))), card: now.get(id) } };
});
writeFileSync(out, JSON.stringify(rows, null, 1));
for (const x of rows) console.log(x.id.padEnd(28), 'real', x.real.score.toFixed(2), '| before', x.before.score.toFixed(2), x.before.card?.toFixed(3), '| after', x.after.score.toFixed(2), x.after.card?.toFixed(3), '|', x.before.why[0]?.slice(0, 70));
