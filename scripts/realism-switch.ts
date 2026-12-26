// Realism v2 switch check (docs/judges.md "Measurement"): does a feature act as a step, do real takes still score high,
// and does the lively-stance facing change (HUMANOID_FACING) still collect a free realism gain? Offline, free.
//
//   npx tsx scripts/realism-switch.ts [--variants v2,v2.1] [--out out/measure/realism]
//
//  1. switches: per feature, the partial dependence of the full model's margin over 300 generated training windows
//     (out/realism/v2-dataset.json); the largest single-threshold jump (logit) and the total range.
//  2. mocap: every motionlib take scored with its out-of-fold model (the fold trained without its performer).
//  3. generated: the bench's generic decisions (quality8 / quality8off / held-out q8 runs) compiled at HEAD; clip AUC
//     real vs generated.
//  4. facing: the decisions of quality1 / -r2 / -r3 / heldout-q1 compiled at HEAD with HUMANOID_FACING=0 and on.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { loadRealismV2, judgeRealismV2, realismGroupKey, trackToClip, softSplitsFor, type RealismV2Variant } from '../src/humanoid/realism/v2.js';
import { gbdtContributions, gbdtContributionsSoft, rocAuc } from '../src/humanoid/realism/model.js';
import { compileWithEdits } from '../src/humanoid/critic/edits.js';
import { facingYaws, yawTravel } from '../src/humanoid/realism/features.js';
import { denseFramesV2 } from '../src/humanoid/realism/v2.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

const argv = process.argv.slice(2);
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const OUT = val('--out') ?? 'out/measure/realism';
const VARIANTS = (val('--variants') ?? 'v2,v2.1').split(',') as RealismV2Variant[];
mkdirSync(OUT, { recursive: true });
const sig4 = (x: number) => 1 / (1 + Math.exp(-x / 4));
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const sd = (xs: number[]) => { const m = mean(xs); return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, xs.length - 1)); };
const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(p * (s.length - 1))]; };
const f3 = (x: number) => (Number.isFinite(x) ? x.toFixed(3) : '–');
const L: string[] = ['# Realism v2 switch check (scripts/realism-switch.ts)', ''];
const J: Record<string, unknown> = {};

// ---------------- 1. switches ----------------
{
  const m = loadRealismV2();
  const ds = JSON.parse(readFileSync('out/realism/v2-dataset.json', 'utf8')) as { features: string[]; rows: Array<{ kind: string; y: number; x: number[] }> };
  const idx = m.features.map((f) => ds.features.indexOf(f));
  const every = <T,>(xs: T[], n: number) => xs.filter((_, i) => i % Math.ceil(xs.length / n) === 0);
  const G = every(ds.rows.filter((r) => r.kind === 'gen'), 300).map((r) => idx.map((i) => r.x[i]));
  const Rl = every(ds.rows.filter((r) => r.y === 1), 300).map((r) => idx.map((i) => r.x[i]));
  const rows: Array<Record<string, number | string>> = [];
  for (let f = 0; f < m.features.length; f++) {
    const vals = [...G, ...Rl].map((x) => x[f]);
    const lo = q(vals, 0.02), hi = q(vals, 0.98);
    const thrs = [...new Set(m.full.trees.flatMap((t) => t.filter((n) => n.f === f).map((n) => n.thr)))].filter((t) => t >= lo && t <= hi).sort((a, b) => a - b);
    if (!thrs.length) continue;
    const out: Record<string, number | string> = { feature: m.features[f], genP50: q(G.map((x) => x[f]), 0.5), realP50: q(Rl.map((x) => x[f]), 0.5) };
    for (const v of VARIANTS) {
      const soft = v === 'v2.1' ? softSplitsFor(m.features) : [];
      const pd = (val: number) => mean(G.map((x) => { const y = [...x]; y[f] = val; const c = soft.length ? gbdtContributionsSoft(m.full, y, soft) : gbdtContributions(m.full, y); return c.bias + c.contrib.reduce((a, b) => a + b, 0); }));
      // the step at a threshold: PD just above minus PD at it (a hard split jumps there; a soft one is continuous)
      let jump = 0, at = 0;
      for (const t of thrs) { const d = Math.abs(pd(t + 1e-6 * Math.max(1, Math.abs(t))) - pd(t)); if (d > jump) { jump = d; at = t; } }
      const grid = Array.from({ length: 41 }, (_, i) => lo + ((hi - lo) * i) / 40).map(pd);
      out[`${v}.jump`] = jump; out[`${v}.at`] = at; out[`${v}.range`] = Math.max(...grid) - Math.min(...grid);
    }
    rows.push(out);
  }
  rows.sort((a, b) => (b[`${VARIANTS[0]}.jump`] as number) - (a[`${VARIANTS[0]}.jump`] as number));
  L.push('## 1. Switch features (partial dependence over 300 generated training windows, logit)', '',
    'Step = the jump of the partial dependence at one split threshold (a hard split jumps there, a soft one does not); range = max - min over the p2-p98 span. The p50 columns are the training cache (yaw_rate there is the root yaw).', '',
    `| feature | generated p50 | real p50 | ${VARIANTS.map((v) => `${v} largest step (at) | ${v} range`).join(' | ')} |`, `|---|---|---|${VARIANTS.map(() => '---|---|').join('')}`,
    ...rows.slice(0, 12).map((r) => `| ${r.feature} | ${f3(r.genP50 as number)} | ${f3(r.realP50 as number)} | ${VARIANTS.map((v) => `${(r[`${v}.jump`] as number).toFixed(2)} (${f3(r[`${v}.at`] as number)}) | ${(r[`${v}.range`] as number).toFixed(2)}`).join(' | ')} |`), '');
  J.switches = rows.slice(0, 20);
}

// ---------------- 2. mocap ----------------
const index = JSON.parse(readFileSync('data/motionlib/index.json', 'utf8')) as { clips: Array<{ id: string; performer: string; label: string; description?: string }> };
const tracks = JSON.parse(gunzipSync(readFileSync('data/motionlib/tracks.json.gz')).toString('utf8')) as Record<string, { frames: unknown[] }>;
const real: Record<string, number[]> = Object.fromEntries(VARIANTS.map((v) => [v, []]));
const realWin: Record<string, number[]> = Object.fromEntries(VARIANTS.map((v) => [v, []]));
for (const c of index.clips) {
  const tr = tracks[c.id];
  if (!tr || tr.frames.length < 40) continue;
  const clip = trackToClip(tr as never, c.description || c.label);
  const groupKey = realismGroupKey({ kind: 'real', performer: c.performer });
  for (const v of VARIANTS) {
    try { const r = judgeRealismV2(clip, undefined, { variant: v, groupKey }); real[v].push(r.logit); realWin[v].push(...r.windows.map((w) => w.score)); } catch { /* short */ }
  }
}

// ---------------- 3. generated (bench, HEAD) ----------------
type Run = { key: string; id: string; route: { staged: string[]; anchor?: string } };
const decisionsOf = (label: string, filter: (r: Run) => boolean) => {
  const p = `out/bench/${label}/results.json`;
  if (!existsSync(p)) return [] as Array<{ label: string; key: string; id: string; d: SequenceDecision }>;
  return (JSON.parse(readFileSync(p, 'utf8')).runs as Run[]).filter(filter).map((r) => ({ label, key: r.key, id: r.id, d: JSON.parse(readFileSync(`out/bench/${label}/decisions/${r.key.replace(/[^\w@-]/g, '_')}.json`, 'utf8')) as SequenceDecision }));
};
const generic = (r: Run) => !r.route.staged.length && !r.route.anchor;
const genSet = ['quality8', 'quality8off', 'heldout-q8off', 'heldout2-q8off', 'heldout3-q8off', 'heldout4-q8off'].flatMap((l) => decisionsOf(l, generic));
const gen: Record<string, number[]> = Object.fromEntries(VARIANTS.map((v) => [v, []]));
const yawRates: { root: number[]; facing: number[] } = { root: [], facing: [] };
for (const g of genSet) {
  let clip: HumanoidClip;
  try { clip = compileWithEdits(g.d); } catch { continue; }
  const fr = denseFramesV2(clip), T = Math.max(1e-3, (fr[fr.length - 1].t - fr[0].t) / 1000);
  yawRates.root.push(yawTravel(fr.map((x) => x.root.yaw)) / T); yawRates.facing.push(yawTravel(facingYaws(fr)) / T);
  for (const v of VARIANTS) try { gen[v].push(judgeRealismV2(clip, undefined, { variant: v }).logit); } catch { /* short */ }
}
L.push('## 2-3. Real takes (out-of-fold) and generated bench clips (HEAD)', '',
  '| variant | real takes | real mean logit | real realism part sig(logit/4) | real windows p > 0.5 | generated clips | generated mean logit | generated realism part | clip AUC real vs generated |', '|---|---|---|---|---|---|---|---|---|');
for (const v of VARIANTS) {
  const auc = rocAuc([...real[v], ...gen[v]], [...real[v].map(() => 1), ...gen[v].map(() => 0)]);
  L.push(`| ${v} | ${real[v].length} | ${f3(mean(real[v]))} | ${f3(mean(real[v].map(sig4)))} | ${f3(mean(realWin[v].map((p) => (p > 0.5 ? 1 : 0))))} | ${gen[v].length} | ${f3(mean(gen[v]))} | ${f3(mean(gen[v].map(sig4)))} | ${f3(auc)} |`);
  J[`real/${v}`] = { n: real[v].length, meanLogit: mean(real[v]), part: mean(real[v].map(sig4)), p10: q(real[v], 0.1) };
  J[`gen/${v}`] = { n: gen[v].length, meanLogit: mean(gen[v]), part: mean(gen[v].map(sig4)), auc };
}
L.push('', `Generated clips' yaw rate (deg/s, whole clip) p10 / p50 / p90: root ${[0.1, 0.5, 0.9].map((p) => q(yawRates.root, p).toFixed(1)).join(' / ')}, facing (pelvis + shoulders) ${[0.1, 0.5, 0.9].map((p) => q(yawRates.facing, p).toFixed(1)).join(' / ')}; share under 2 deg/s: root ${f3(mean(yawRates.root.map((x) => (x < 2 ? 1 : 0))))}, facing ${f3(mean(yawRates.facing.map((x) => (x < 2 ? 1 : 0))))}.`, '');
J.yawRates = { root: [0.1, 0.5, 0.9].map((p) => q(yawRates.root, p)), facing: [0.1, 0.5, 0.9].map((p) => q(yawRates.facing, p)) };

// ---------------- 4. facing tweak ----------------
const facingSet = ['quality1', 'quality1-r2', 'quality1-r3', 'heldout-q1'].flatMap((l) => decisionsOf(l, generic));
const compileEnv = (d: SequenceDecision, facing: '0' | undefined) => {
  const old = process.env.HUMANOID_FACING;
  if (facing === undefined) delete process.env.HUMANOID_FACING; else process.env.HUMANOID_FACING = facing;
  try { return compileWithEdits(d); } finally { if (old === undefined) delete process.env.HUMANOID_FACING; else process.env.HUMANOID_FACING = old; }
};
const diffs: Record<string, number[]> = Object.fromEntries(VARIANTS.map((v) => [v, []]));
const yawNeutral: number[] = [];
for (const g of facingSet) {
  let off: HumanoidClip, on: HumanoidClip;
  try { off = compileEnv(g.d, '0'); on = compileEnv(g.d, undefined); } catch { continue; }
  for (const v of VARIANTS) {
    try { diffs[v].push(sig4(judgeRealismV2(on, undefined, { variant: v }).logit) - sig4(judgeRealismV2(off, undefined, { variant: v }).logit)); } catch { /* short */ }
  }
  try {
    const yn = (c: HumanoidClip) => { const r = judgeRealismV2(c, undefined, { variant: 'v2' }); return r.logit - (r.top.find((t) => t.feature === 'yaw_rate')?.contrib ?? 0); };
    yawNeutral.push(sig4(yn(on)) - sig4(yn(off)));
  } catch { /* short */ }
}
// the realism part's share of the combined score when every part is present: 0.8 x 0.289 / (0.289 + 0.135 + 0.134)
const SHARE = (0.8 * 0.289) / (0.289 + 0.135 + 0.134);
L.push(`## 4. The facing change (HUMANOID_FACING=0 -> on, same decisions, ${facingSet.length} generic runs of quality1 / -r2 / -r3 / heldout-q1, compiled at HEAD)`, '',
  `Quality effect = realism part change x ${SHARE.toFixed(3)} (its share of the combined score with every part present).`, '',
  '| variant | runs | realism part on - off | +- se | est. quality effect | runs up / down |', '|---|---|---|---|---|---|');
for (const v of VARIANTS) {
  const d = diffs[v];
  L.push(`| ${v} | ${d.length} | ${f3(mean(d))} | ${f3(sd(d) / Math.sqrt(d.length))} | ${f3(mean(d) * SHARE)} | ${d.filter((x) => x > 0).length} / ${d.filter((x) => x < 0).length} |`);
  J[`facing/${v}`] = { n: d.length, part: mean(d), se: sd(d) / Math.sqrt(d.length), quality: mean(d) * SHARE };
}
L.push(`| v2 minus its yaw_rate contribution | ${yawNeutral.length} | ${f3(mean(yawNeutral))} | ${f3(sd(yawNeutral) / Math.sqrt(yawNeutral.length))} | ${f3(mean(yawNeutral) * SHARE)} | ${yawNeutral.filter((x) => x > 0).length} / ${yawNeutral.filter((x) => x < 0).length} |`, '');
writeFileSync(`${OUT}/switch.md`, L.join('\n') + '\n');
writeFileSync(`${OUT}/switch.json`, JSON.stringify(J, null, 1));
console.log(L.join('\n'));
