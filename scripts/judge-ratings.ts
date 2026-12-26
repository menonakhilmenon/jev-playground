// Combined-judge parts vs the user's own ratings (docs/gen-bench.md "Measurement", docs/ratings.md). Read-only on
// data/ratings: it prints and writes AGGREGATES only (out/ratings/parts.{md,json}); no prompt, note or clip id.
//
//   npx tsx scripts/judge-ratings.ts [--rejudge] [--samples 3] [--dir data/ratings]
//
// Per rated clip (latest revision per ratingId; label = thumb, else the mean axis >= 3.5 / <= 2.5): the combined
// judge's parts as the server broadcast them (judge.breakdown.parts), or, with --rejudge, the clip re-judged now from
// its archive (data/ratings/clips/, the clip as the page showed it) with the measurement judge (k samples, realism
// v2.1). Reports per part the AUC for the thumb (Hanley-McNeil se), Spearman against each 1-5 axis, and a
// cross-validated logistic re-weighting of the parts against the fixed combined score. A re-weighting is only
// proposed when its CV AUC beats the combined score's by more than 2 se.
import { mkdirSync, writeFileSync } from 'node:fs';
import { RatingsStore } from '../src/humanoid/calibrate/store.js';
import { RATING_AXES } from '../src/humanoid/calibrate/types.js';
import { auc, aucSE, crossValidate, spearman } from '../src/humanoid/calibrate/metrics.js';
import { MIN_PER_CLASS, MIN_RATINGS } from '../src/humanoid/calibrate/reward.js';
import { FileJudgeCache } from '../src/humanoid/judge/sampling.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

const argv = process.argv.slice(2);
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const store = new RatingsStore(val('--dir'));
const PARTS = ['matchesPrompt', 'videoIntent', 'videoMotion', 'realism', 'tier1', 'moveReference', 'intent', 'motion', 'quality'] as const;
type Row = { y?: 0 | 1; axes: Partial<Record<(typeof RATING_AXES)[number], number>>; v: Partial<Record<(typeof PARTS)[number], number>> };

const recs = store.read();
const rows: Row[] = [];
let ctx: Awaited<ReturnType<typeof import('./judge-measure-lib.js').openJudgeCtx>> | undefined;
const cache = argv.includes('--rejudge') ? new FileJudgeCache('out/bench/_judge-cache.jsonl') : undefined;
for (const r of recs) {
  const thumb = r.rating.thumb;
  const ax = RATING_AXES.map((a) => r.rating.axes?.[a]).filter((x): x is number => typeof x === 'number');
  const m = ax.length ? ax.reduce((a, b) => a + b, 0) / ax.length : undefined;
  const y: 0 | 1 | undefined = thumb ? (thumb === 'up' ? 1 : 0) : m === undefined ? undefined : m >= 3.5 ? 1 : m <= 2.5 ? 0 : undefined;
  const row: Row = { y, axes: { ...(r.rating.axes ?? {}) }, v: {} };
  const b = (r.judge as { breakdown?: { parts?: Record<string, number>; intent?: number; motion?: number } } | undefined)?.breakdown;
  if (b?.parts) Object.assign(row.v, b.parts, { intent: b.intent, motion: b.motion });
  const reward = (r.judge as { reward?: number } | undefined)?.reward;
  if (typeof reward === 'number') row.v.quality = reward;
  if (cache && r.clipRef) {
    const a = store.readArchive(r.clipRef);
    if (a?.decision) {
      const lib = await import('./judge-measure-lib.js');
      ctx ??= await lib.openJudgeCtx();
      const d = a.decision as SequenceDecision;
      const clip = (a.clip as HumanoidClip | undefined) ?? ctx.compile(d);
      const j = await ctx.judge(d, clip, { samples: Number(val('--samples') ?? 3), cache });
      row.v = { ...j.parts, intent: j.intent, motion: j.motion, quality: j.quality };
    }
  }
  rows.push(row);
}
await ctx?.close();

const lab = rows.filter((r) => r.y !== undefined);
const n1 = lab.filter((r) => r.y === 1).length, n0 = lab.length - n1;
const f = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : '–');
const L: string[] = ['# Judge parts vs your ratings (scripts/judge-ratings.ts)', '', `${recs.length} ratings, ${lab.length} labelled (${n1} up / ${n0} down)${argv.includes('--rejudge') ? ', parts re-judged now' : ', parts as judged at rating time'}.`, ''];
const J: Record<string, unknown> = { ratings: recs.length, labelled: lab.length, up: n1, down: n0 };
if (lab.length < 10 || !n1 || !n0) {
  L.push(`Too few labelled ratings to say anything (need >= 10 with both classes; a re-weighting needs >= ${MIN_RATINGS} with >= ${MIN_PER_CLASS} per class).`);
} else {
  L.push('| part | n | AUC (thumb) | se | ' + RATING_AXES.map((a) => `Spearman ${a}`).join(' | ') + ' |', '|---|---|---|---|' + RATING_AXES.map(() => '---|').join(''));
  const per: Record<string, unknown> = {};
  for (const p of PARTS) {
    const xs = lab.map((r) => r.v[p]);
    const ok = xs.filter((x) => x !== undefined).length;
    if (!ok) continue;
    const a = auc(xs, lab.map((r) => r.y!));
    const rho = RATING_AXES.map((ax) => spearman(rows.map((r) => r.v[p]), rows.map((r) => r.axes[ax])));
    per[p] = { n: ok, auc: a, se: aucSE(a, n1, n0), rho: rho.map((x) => x.rho) };
    L.push(`| ${p} | ${ok} | ${f(a)} | ${f(aucSE(a, n1, n0))} | ${rho.map((x) => `${f(x.rho)} (${x.n})`).join(' | ')} |`);
  }
  J.parts = per;
  if (lab.length >= MIN_RATINGS && n1 >= MIN_PER_CLASS && n0 >= MIN_PER_CLASS) {
    const feats = ['matchesPrompt', 'videoIntent', 'videoMotion', 'realism', 'tier1'] as const;
    const cv = crossValidate(lab.map((r) => feats.map((k) => r.v[k])), lab.map((r) => r.y!), [...feats], { k: 5 });
    const base = auc(lab.map((r) => r.v.quality), lab.map((r) => r.y!));
    const se = aucSE(base, n1, n0);
    const strong = cv.auc - base > 2 * se;
    J.reweight = { cvAuc: cv.auc, combinedAuc: base, se, propose: strong };
    L.push('', `Re-weighting (5-fold CV logistic on ${feats.join(', ')}): CV AUC ${f(cv.auc)} vs the combined score ${f(base)} (se ${f(se)}): ${strong ? 'better by > 2 se: worth proposing' : 'not clearly better: keep the weights'}.`);
  } else L.push('', `Re-weighting not fitted: needs >= ${MIN_RATINGS} labelled ratings with >= ${MIN_PER_CLASS} per class.`);
}
mkdirSync('out/ratings', { recursive: true });
writeFileSync('out/ratings/parts.md', L.join('\n') + '\n');
writeFileSync('out/ratings/parts.json', JSON.stringify(J, null, 1));
console.log(L.join('\n'));
process.exit(0);
