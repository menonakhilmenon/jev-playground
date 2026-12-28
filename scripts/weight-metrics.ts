// Weight metrics (docs/gen-bench.md "Weight", src/humanoid/judge/weight.ts): the centre of mass's vertical travel,
// knee flexion, weight over the feet, planted-foot swivel and the body's part in the arms' moves, on the saved generic
// decisions of bench labels compiled two ways, against the motionlib takes.
//
//   npx tsx scripts/weight-metrics.ts --labels q13-h1,q14-h1-b1 [--env-a '{}'] [--env-b '{"HUMANOID_X":"1"}']
//        [--shard 0/4] [--out rows.json]           compile, sample, measure; print the A | B table
//   npx tsx scripts/weight-metrics.ts --report rows0.json,rows1.json [--real real.json]   merge shards, print the table
//   npx tsx scripts/weight-metrics.ts --real [--out real.json]   the motionlib reference (aggregates only)
//
// Generic runs only (no staged module, no anchor); each label compiles with its recorded env (meta.env), then the arm's.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { compileWithEdits } from '../src/humanoid/critic/edits.js';
import { REAL_WEIGHT, WEIGHT_KEYS, summarizeWeight, weightOfClip, type ClipWeight } from '../src/humanoid/judge/weight.js';
import type { SequenceDecision } from '../src/humanoid/types.js';

const argv = process.argv.slice(2);
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const OUT = 'out/bench';

interface Row { label: string; key: string; a: ClipWeight & { hash: string }; b?: ClipWeight & { hash: string } }

const compileEnv = (env: Record<string, string> | undefined) => Object.fromEntries(Object.entries(env ?? {}).filter(([k]) => /^HUMANOID_|^REAL_MOTION$|^TIMELINE$/.test(k)));
function withEnv<T>(env: Record<string, string>, fn: () => T): T {
  const old: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) { old[k] = process.env[k]; process.env[k] = v; }
  try { return fn(); } finally { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}
const hashOf = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16); };

function measure(d: SequenceDecision, env: Record<string, string>): Row['a'] {
  // sampling reads some switches too: keep the arm's env set while sampling
  return withEnv(env, () => {
    const clip = compileWithEdits(d);
    const { id: _id, ...rest } = clip as { id: string };
    return { ...weightOfClip(clip, 1), hash: hashOf(JSON.stringify(rest)) };
  });
}

const f = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : 'n/a');
const DIGITS: Partial<Record<keyof ClipWeight, number>> = { comY: 2, comVy: 2, knee: 1, kneeSd: 2, kneeP95: 1, kneeLR: 1, lat: 1, fore: 1, footSpin: 1, footTurn: 1, pelvisRel: 1, chestRel: 1, bodyArm: 3, corr: 2, lead: 0, comVyArm: 2, settle: 1, hipsY: 2, hipsLat: 1, hipsFore: 1, upLat: 1, upFore: 1, cbLat: 2, cbFore: 2, hipsArm: 3, hipsCorr: 2, comOff: 1, twist: 1, hipsVyCorr: 2, cbForeK: 2, cbLatK: 2 };
function table(rows: Row[], real: Record<string, number> = REAL_WEIGHT): string {
  const arms: [string, ClipWeight[]][] = [['A', rows.map((r) => r.a)]];
  if (rows.length && rows.every((r) => r.b)) arms.push(['B', rows.map((r) => r.b!)]);
  const S = arms.map(([n, rs]) => [n, summarizeWeight(rs)] as const);
  const L = [`| metric (p50 over clips; p25..p75; p90) | real (p50 / p90) | ${S.map(([n]) => n).join(' | ')} |`, `|---|---|${S.map(() => '---').join('|')}|`];
  for (const k of WEIGHT_KEYS) L.push(`| ${k} | ${f(real[k] ?? NaN, DIGITS[k])} / ${f(real[k + '_p90'] ?? NaN, DIGITS[k])} | ${S.map(([, s]) => `${f(s[k].p50, DIGITS[k])} (${f(s[k].p25, DIGITS[k])}..${f(s[k].p75, DIGITS[k])}; p90 ${f(s[k].p90, DIGITS[k])})`).join(' | ')} |`);
  L.push('', `clips ${rows.length}; standing >= 1 s: ${arms.map(([n, rs]) => `${n} ${rs.filter((r) => r.standS >= 1).length}`).join(', ')}${arms.length > 1 ? `; changed ${rows.filter((r) => r.a.hash !== r.b!.hash).length}` : ''}`);
  if (arms.length > 1) {
    const ch = rows.filter((r) => r.a.hash !== r.b!.hash);
    const SA = summarizeWeight(ch.map((r) => r.a)), SB = summarizeWeight(ch.map((r) => r.b!));
    L.push('', '| metric, changed clips only | A | B |', '|---|---|---|');
    for (const k of WEIGHT_KEYS) L.push(`| ${k} | ${f(SA[k].p50, DIGITS[k])} | ${f(SB[k].p50, DIGITS[k])} |`);
  }
  return L.join('\n');
}

if (argv.includes('--real') && !val('--report')) {
  const index = JSON.parse(readFileSync('data/motionlib/index.json', 'utf8')) as { clips: { id: string; label: string }[] };
  const tracks = JSON.parse(gunzipSync(readFileSync('data/motionlib/tracks.json.gz')).toString('utf8'));
  const { trackToClip } = await import('../src/humanoid/realism/v2.js');
  const rows: ClipWeight[] = [];
  for (const c of index.clips) {
    const tr = tracks[c.id];
    if (!tr) continue;
    try { rows.push(weightOfClip({ ...trackToClip(tr, c.label), recorded: true }, 4)); } catch (e) { console.error('real', c.id, (e as Error).message); }
  }
  const s = summarizeWeight(rows);
  const round = Object.fromEntries(Object.entries(s).flatMap(([k, v]) => [[k, Math.round(v.p50 * 1000) / 1000], [k + '_p90', Math.round(v.p90 * 1000) / 1000]]));
  console.log(JSON.stringify({ clips: rows.length, standing: rows.filter((r) => r.standS >= 1).length, ...round }));
  console.log(JSON.stringify(Object.fromEntries(Object.entries(s).map(([k, v]) => [k, [v.p25, v.p75].map((x) => Math.round(x * 1000) / 1000)]))));
  if (val('--out')) writeFileSync(val('--out')!, JSON.stringify(round));
} else if (val('--report')) {
  const rows = val('--report')!.split(',').flatMap((p) => JSON.parse(readFileSync(p, 'utf8')) as Row[]);
  console.log(table(rows, val('--real') ? JSON.parse(readFileSync(val('--real')!, 'utf8')) : REAL_WEIGHT));
} else if (val('--labels')) {
  const envA = JSON.parse(val('--env-a') ?? '{}') as Record<string, string>;
  const envB = val('--env-b') ? (JSON.parse(val('--env-b')!) as Record<string, string>) : undefined;
  const [si, sn] = (val('--shard') ?? '0/1').split('/').map(Number);
  const rows: Row[] = [];
  let k = 0;
  for (const l of val('--labels')!.split(',')) {
    const fl = JSON.parse(readFileSync(`${OUT}/${l}/results.json`, 'utf8')) as { meta: { env?: Record<string, string> }; runs: { key: string; route?: { staged?: string[]; anchor?: string } }[] };
    for (const r of fl.runs) {
      if (r.route?.staged?.length || r.route?.anchor) continue;
      const p = `${OUT}/${l}/decisions/${r.key.replace(/[^\w@-]/g, '_')}.json`;
      if (!existsSync(p)) continue;
      if (k++ % sn !== si) continue;
      const d = JSON.parse(readFileSync(p, 'utf8')) as SequenceDecision;
      const base = compileEnv(fl.meta.env);
      try {
        const a = measure(d, { ...base, ...envA });
        rows.push({ label: l, key: r.key, a, ...(envB ? { b: measure(d, { ...base, ...envB }) } : {}) });
      } catch (e) { console.error(`${l}:${r.key} ERROR ${(e as Error).message.slice(0, 160)}`); }
    }
  }
  if (val('--out')) writeFileSync(val('--out')!, JSON.stringify(rows));
  console.log(table(rows));
} else {
  console.log('usage: --labels l1,l2 [--env-a json] [--env-b json] [--shard i/n] [--out rows.json] | --report rows.json,... [--real real.json] | --real');
}
