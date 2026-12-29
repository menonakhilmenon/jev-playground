// Script fidelity metrics (docs/gen-bench.md "Script fidelity", src/humanoid/judge/fidelity.ts): how many of the
// script's measurable body instructions each stage of the pipeline still carries, on the saved decisions of bench
// labels (generic and anchored clips; staged modules are skipped), compiled two ways.
//
//   npx tsx scripts/script-fidelity-metrics.ts --labels q13-h1,... [--env-a '{}'] [--env-b '{"HUMANOID_X":"0"}'] [--shard i/n] [--out rows.json]
//   npx tsx scripts/script-fidelity-metrics.ts --report rows.json[,rows2.json]
//
// Report: the share of targets met at each stage (A and B), the targets each stage loses and gains against the one
// before it (ranked), and the share met by kind.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { compileWithEdits } from '../src/humanoid/critic/edits.js';
import { FIDELITY_STAGES, clipFidelity, type BeatFidelity, type FidelityStage } from '../src/humanoid/judge/fidelity.js';
import type { SequenceDecision } from '../src/humanoid/types.js';

const argv = process.argv.slice(2);
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const OUT = 'out/bench';

export interface FidelityRow extends Omit<BeatFidelity, 'ok'> { label: string; key: string; group: string; a: BeatFidelity['ok']; b: BeatFidelity['ok'] }

function withEnv<T>(env: Record<string, string>, fn: () => T): T {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) { prev[k] = process.env[k]; process.env[k] = v; }
  try { return fn(); } finally { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}

export function fidelityRows(labels: string[], envA: Record<string, string>, envB: Record<string, string>, shard?: [number, number]): FidelityRow[] {
  const rows: FidelityRow[] = [];
  for (const label of labels) {
    const res = JSON.parse(readFileSync(`${OUT}/${label}/results.json`, 'utf8')) as { runs: { id: string; seed: number; route?: { staged?: unknown[]; anchor?: unknown } }[] };
    for (const [ri, r] of res.runs.entries()) {
      if (shard && (ri) % shard[1] !== shard[0]) continue;
      const group = r.route?.staged?.length ? 'staged' : r.route?.anchor ? 'anchored' : 'generic';
      if (group === 'staged') continue;
      const p = `${OUT}/${label}/decisions/${r.id}@${r.seed}.json`;
      if (!existsSync(p)) continue;
      const d = JSON.parse(readFileSync(p, 'utf8')) as SequenceDecision;
      if (!d.plan?.script) continue;
      let fa: BeatFidelity[], fb: BeatFidelity[];
      try {
        fa = withEnv(envA, () => clipFidelity(d, compileWithEdits(d)));
        fb = withEnv(envB, () => clipFidelity(d, compileWithEdits(d)));
      } catch { continue; }
      for (let i = 0; i < fa.length; i++) rows.push({ label, key: `${r.id}@${r.seed}`, group, beat: fa[i].beat, targets: fa[i].targets, t: fb[i]?.t ?? fa[i].t, a: fa[i].ok, b: fb[i]?.ok ?? fa[i].ok });
    }
  }
  return rows;
}

export function fidelityReport(rows: FidelityRow[]): string {
  const L: string[] = [];
  const n = rows.reduce((s, r) => s + r.targets.length, 0);
  const met = (arm: 'a' | 'b', s: FidelityStage, pred: (r: FidelityRow, i: number) => boolean = () => true) => {
    let k = 0, m = 0;
    for (const r of rows) r.targets.forEach((_, i) => { if (!pred(r, i)) return; m++; if (r[arm][s][i]) k++; });
    return m ? k / m : NaN;
  };
  L.push(`${rows.length} beats, ${n} targets (${new Set(rows.map((r) => r.key + r.label)).size} clips)`, '');
  L.push(`| arm | ${FIDELITY_STAGES.join(' | ')} |`, `|---|${FIDELITY_STAGES.map(() => '---').join('|')}|`);
  for (const arm of ['a', 'b'] as const) L.push(`| ${arm.toUpperCase()} | ${FIDELITY_STAGES.map((s) => met(arm, s).toFixed(3)).join(' | ')} |`);
  for (const arm of ['a', 'b'] as const) {
    L.push('', `stage losses, ${arm.toUpperCase()} (targets met at the stage before, not at this one; gained the other way):`, '| stage | lost | gained | net | most lost |', '|---|---|---|---|---|');
    L.push(`| script -> decisions | ${(1 - met(arm, 'decisions')).toFixed(3)} (never met) | | | |`);
    for (let k = 1; k < FIDELITY_STAGES.length; k++) {
      const s0 = FIDELITY_STAGES[k - 1], s1 = FIDELITY_STAGES[k];
      let lost = 0, gained = 0; const by = new Map<string, number>();
      for (const r of rows) r.targets.forEach((t, i) => { const x = r[arm][s0][i], y = r[arm][s1][i]; if (x && !y) { lost++; by.set(`${t.part}/${t.kind}`, (by.get(`${t.part}/${t.kind}`) ?? 0) + 1); } if (!x && y) gained++; });
      L.push(`| ${s0} -> ${s1} | ${(lost / n).toFixed(3)} | ${(gained / n).toFixed(3)} | ${((gained - lost) / n).toFixed(3)} | ${[...by].sort((p, q) => q[1] - p[1]).slice(0, 4).map(([kk, v]) => `${kk} ${v}`).join(', ')} |`);
    }
  }
  const kinds = [...new Set(rows.flatMap((r) => r.targets.map((t) => `${t.part}/${t.kind}`)))].sort();
  L.push('', '| kind | n | decisions | staged | A fitted | B fitted | A keys | B keys | A final | B final |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const k of kinds) {
    const pred = (r: FidelityRow, i: number) => `${r.targets[i].part}/${r.targets[i].kind}` === k;
    const m = rows.reduce((s, r) => s + r.targets.filter((t) => `${t.part}/${t.kind}` === k).length, 0);
    L.push(`| ${k} | ${m} | ${met('a', 'decisions', pred).toFixed(2)} | ${met('a', 'staged', pred).toFixed(2)} | ${(['fitted', 'keys', 'final'] as const).map((s) => `${met('a', s, pred).toFixed(2)} | ${met('b', s, pred).toFixed(2)}`).join(' | ')} |`);
  }
  return L.join('\n');
}

if (process.argv[1]?.endsWith('script-fidelity-metrics.ts')) {
  if (val('--report')) {
    const rows = val('--report')!.split(',').flatMap((f) => JSON.parse(readFileSync(f, 'utf8')) as FidelityRow[]);
    console.log(fidelityReport(rows));
  } else {
    const sh = val('--shard')?.split('/').map(Number) as [number, number] | undefined;
    const rows = fidelityRows((val('--labels') ?? '').split(',').filter(Boolean), JSON.parse(val('--env-a') ?? '{}'), JSON.parse(val('--env-b') ?? '{}'), sh);
    if (val('--out')) writeFileSync(val('--out')!, JSON.stringify(rows));
    console.log(fidelityReport(rows));
  }
}
