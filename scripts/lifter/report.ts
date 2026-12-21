// Stage 2 lifter: summary of a bake-off evaluation directory (gt.json / reproj.json from scripts/videoguide-bakeoff.ts
// gt|reproj --res <dir>), with paired comparisons against MediaPipe and Apple Vision (docs/video-guided-results/lifter.md).
//
//   npx tsx scripts/lifter/report.ts --res out/lifter/eval/e1 --model lifter-e1 [--line e1]   # -> <res>/summary.md
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { BONE_GROUPS } from '../../src/humanoid/imagekeys/accuracy.js';
import { bootCI, fmt, fmtCI, mean } from '../videoguide-lib.js';

const argv = process.argv.slice(2);
const val = (f: string, d?: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
const RES = val('--res')!, M = val('--model')!;
interface GtRow { model: string; seq: string; view: string; method: string; mean: number; group: Record<string, number>; flipAll: number }
interface RpRow { model: string; clip: string; method: string; mean: number }
const G = JSON.parse(readFileSync(`${RES}/gt.json`, 'utf8')) as GtRow[];
const R = existsSync(`${RES}/reproj.json`) ? (JSON.parse(readFileSync(`${RES}/reproj.json`, 'utf8')) as RpRow[]) : [];
const L: string[] = [`# ${M}: GT and Commons summary`, ''];
const rows = (m: string, me: string) => G.filter((r) => r.model === m && r.method === me);
const has = (m: string, me: string) => rows(m, me).length > 0;
const models = [...new Set(G.map((r) => r.model))];
const methods = ['direct', 'D/default', 'D/lifter', 'D/raise', 'D/legacy', 'A+L/default', 'A+L/lifter', 'A+L/raise', 'A+L/legacy'];
L.push('## GT mean bone error (deg) and depth sign wrong', '', `| model | method | mean | ${BONE_GROUPS.join(' | ')} | sign wrong % |`, `|---|---|---|${BONE_GROUPS.map(() => '---').join('|')}|---|`);
for (const me of methods) for (const m of models) {
  const rs = rows(m, me);
  if (!rs.length) continue;
  L.push(`| ${m} | ${me} | ${fmt(mean(rs.map((r) => r.mean)))} | ${BONE_GROUPS.map((g) => fmt(mean(rs.map((r) => r.group[g])))).join(' | ')} | ${me.startsWith('A+L') ? '–' : fmt(mean(rs.map((r) => r.flipAll)) * 100, 0)} |`);
}
/** Paired per-sequence difference a - b (negative = a better). */
const pair = (am: string, ame: string, bm: string, bme: string) => {
  const A = rows(am, ame), B = rows(bm, bme);
  const ps = A.map((a) => [a, B.find((b) => b.seq === a.seq)] as const).filter(([, b]) => b) as Array<readonly [GtRow, GtRow]>;
  return ps;
};
L.push('', '## Paired vs baselines (per sequence, 95% bootstrap CI; negative = lifter better)', '', `| lifter | vs | Δ mean | ${BONE_GROUPS.map((g) => `Δ ${g}`).join(' | ')} | Δ sign wrong (pp) | wins |`, `|---|---|---|${BONE_GROUPS.map(() => '---').join('|')}|---|---|`);
const cmp: Array<[string, string, string]> = [
  ['direct', 'mediapipe', 'direct'], ['direct', 'vision3d', 'direct'],
  ['D/default', 'mediapipe', 'D/default'], ['D/default', 'vision3d', 'D/default'], ['D/lifter', 'mediapipe', 'D/default'], ['D/lifter', 'vision3d', 'D/default'],
  ['A+L/default', 'mediapipe', 'A+L/default'], ['A+L/default', 'vision3d', 'A+L/default'], ['A+L/lifter', 'mediapipe', 'A+L/default'], ['A+L/lifter', 'vision3d', 'A+L/default'], ['D/raise', 'mediapipe', 'D/default'], ['D/raise', 'vision3d', 'D/default'], ['A+L/raise', 'mediapipe', 'A+L/default'], ['A+L/raise', 'vision3d', 'A+L/default'],
];
const summary: Record<string, string> = {};
for (const [me, bm, bme] of cmp) {
  if (!has(M, me) || !has(bm, bme)) continue;
  const ps = pair(M, me, bm, bme);
  const d = (f: (r: GtRow) => number) => ps.map(([a, b]) => f(a) - f(b));
  const dm = d((r) => r.mean);
  const df = d((r) => r.flipAll * 100);
  const wins = dm.filter((x) => x < 0).length;
  const s = `${fmt(mean(dm))} ${fmtCI(bootCI(dm))}`;
  summary[`${me} vs ${bm} ${bme}`] = s;
  L.push(`| ${me} | ${bm} ${bme} | ${s} | ${BONE_GROUPS.map((g) => `${fmt(mean(d((r) => r.group[g])))} ${fmtCI(bootCI(d((r) => r.group[g])))}`).join(' | ')} | ${me.startsWith('A+L') ? '–' : `${fmt(mean(df), 1)} ${fmtCI(bootCI(df), 1)}`} | ${wins}/${ps.length} |`);
}
L.push('', '## GT per sequence (mean deg)', '', `| seq | MP direct | Vision direct | lifter direct | MP A+L/default | Vision A+L/default | lifter A+L/default | lifter A+L/lifter |`, '|---|---|---|---|---|---|---|---|');
for (const seq of [...new Set(G.map((r) => r.seq))]) {
  const g = (m: string, me: string) => fmt(G.find((r) => r.model === m && r.seq === seq && r.method === me)?.mean ?? NaN);
  L.push(`| ${seq.replace('gt_', '')} | ${g('mediapipe', 'direct')} | ${g('vision3d', 'direct')} | ${g(M, 'direct')} | ${g('mediapipe', 'A+L/default')} | ${g('vision3d', 'A+L/default')} | ${g(M, 'A+L/default')} | ${g(M, 'A+L/lifter')} |`);
}
if (R.length) {
  const clips = [...new Set(R.map((r) => r.clip))];
  const rm = (m: string, me: string, c: string) => R.find((r) => r.model === m && r.method === me && r.clip === c)?.mean ?? NaN;
  const cols: Array<[string, string]> = [['mediapipe', 'D/default'], ['mediapipe', 'A+L/default'], ['vision3d', 'D/default'], ['vision3d', 'A+L/default'], [M, 'D/default'], [M, 'A+L/default'], [M, 'D/lifter'], [M, 'A+L/lifter'], [M, 'D/raise'], [M, 'A+L/raise']].filter(([m, me]) => R.some((r) => r.model === m && r.method === me)) as Array<[string, string]>;
  L.push('', '## Commons reprojection (cm; target = MediaPipe 2D)', '', `| clip | ${cols.map(([m, me]) => `${m} ${me}`).join(' | ')} |`, `|---|${cols.map(() => '---').join('|')}|`);
  for (const c of clips) L.push(`| ${c} | ${cols.map(([m, me]) => fmt(rm(m, me, c))).join(' | ')} |`);
  L.push(`| **mean** | ${cols.map(([m, me]) => fmt(mean(clips.map((c) => rm(m, me, c))))).join(' | ')} |`);
  L.push('', '| lifter | vs MediaPipe | Δ cm [CI] |', '|---|---|---|');
  for (const [me, bme] of [['D/default', 'D/default'], ['D/lifter', 'D/default'], ['D/raise', 'D/default'], ['A+L/default', 'A+L/default'], ['A+L/lifter', 'A+L/default'], ['A+L/raise', 'A+L/default']]) {
    if (!R.some((r) => r.model === M && r.method === me)) continue;
    const d = clips.map((c) => rm(M, me, c) - rm('mediapipe', bme, c));
    summary[`reproj ${me}`] = `${fmt(mean(clips.map((c) => rm(M, me, c))))} (Δ ${fmt(mean(d))} ${fmtCI(bootCI(d))})`;
    L.push(`| ${me} | ${bme} | ${fmt(mean(d))} ${fmtCI(bootCI(d))} |`);
  }
}
writeFileSync(`${RES}/summary.md`, L.join('\n') + '\n');
console.log(L.join('\n'));
const q = (me: string) => fmt(mean(rows(M, me).map((r) => r.mean)));
const sw = fmt(mean(rows(M, 'direct').map((r) => r.flipAll)) * 100, 0);
console.log(`\nLINE: GT direct ${q('direct')} | sign ${sw}% | D/default ${q('D/default')} | D/lifter ${q('D/lifter')} | A+L/default ${q('A+L/default')} | A+L/lifter ${q('A+L/lifter')} | D/raise ${q('D/raise')} | A+L/raise ${q('A+L/raise')} | Commons D/default ${summary['reproj D/default'] ?? '–'} | D/lifter ${summary['reproj D/lifter'] ?? '–'} | D/raise ${summary['reproj D/raise'] ?? '–'}`);
