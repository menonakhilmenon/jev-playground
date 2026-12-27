// Flow metrics (docs/gen-bench.md "Flow", src/humanoid/judge/flow.ts): beat-boundary dips, troughs, minima, still
// time, acceleration at keys, transition jerk, on the saved generic decisions of bench labels, compiled two ways.
//
//   npx tsx scripts/beat-flow-metrics.ts --labels q13-h1,q14-h1-b1 [--env-a '{}'] [--env-b '{"HUMANOID_X":"1"}']
//        [--shard 0/4] [--max 40] [--out rows.json]        compile, sample, measure; print the A | B table
//   npx tsx scripts/beat-flow-metrics.ts --report rows0.json,rows1.json   merge shards and print the table
//   npx tsx scripts/beat-flow-metrics.ts --real [--out real.json]          the motionlib reference (aggregates only)
//
// Generic runs only (no staged module, no anchor). Each label compiles with its recorded env (meta.env), then the arm's.
// Both arms are measured with every layer ('full') and with the idle layer off ('noidle'). The anticipation / overshoot
// key stops are on the keys alone.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { compileWithEdits } from '../src/humanoid/critic/edits.js';
import { clipFlow, flowOfPositions, flowPositions, keyStops, summarizeFlow, REAL_FLOW, type BeatFlow, type FlowSummary } from '../src/humanoid/judge/flow.js';
import type { SequenceDecision } from '../src/humanoid/types.js';

const argv = process.argv.slice(2);
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const OUT = 'out/bench';

interface Row { label: string; key: string; a: { full: BeatFlow; noidle: BeatFlow; stops: { kind: string; ratio: number }[]; durMs: number; hash: string }; b?: Row['a'] }

const compileEnv = (env: Record<string, string> | undefined) => Object.fromEntries(Object.entries(env ?? {}).filter(([k]) => /^HUMANOID_|^REAL_MOTION$|^TIMELINE$/.test(k)));
function withEnv<T>(env: Record<string, string>, fn: () => T): T {
  const old: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) { old[k] = process.env[k]; process.env[k] = v; }
  try { return fn(); } finally { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}
const hashOf = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16); };

function measure(d: SequenceDecision, env: Record<string, string>): Row['a'] {
  const clip = withEnv(env, () => compileWithEdits(d));
  const { id: _id, ...rest } = clip as { id: string };
  return { full: clipFlow(clip, 'full'), noidle: clipFlow(clip, 'noidle'), stops: keyStops(clip), durMs: clip.durationMs, hash: hashOf(JSON.stringify(rest)) };
}

const f = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : 'n/a');
const STOP_KINDS = ['anticipation', 'overshoot', 'pose'];
function stopShare(rows: Row['a'][], kind: string) {
  const r = rows.flatMap((x) => x.stops.filter((s) => s.kind === kind).map((s) => s.ratio));
  return { n: r.length, share: r.length ? r.filter((v) => v < 0.1).length / r.length : NaN };
}
/** The table: per arm, with idle off and with every layer. */
function flowTable(rows: Row[], realRef: Partial<FlowSummary> = REAL_FLOW): string {
  const arms: [string, Row['a'][]][] = [['A', rows.map((r) => r.a)]];
  if (rows.every((r) => r.b)) arms.push(['B', rows.map((r) => r.b!)]);
  const L = ['| arm | layers | clips | boundaries | dip p50 | full stops (< 0.15) | trough p50 / p75 ms | prominent minima /s | deep minima /s | still frames | acc at keys | acc p99 m/s^2 | PJ p50 m/s^3 | AUJ p50 m/s^2 | stop spread p50 ms | mean clip s |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|'];
  for (const [name, rs] of arms) {
    for (const m of ['noidle', 'full'] as const) {
      const s = summarizeFlow(rs.map((r) => r[m]));
      L.push(`| ${name} | ${m === 'full' ? 'all' : 'idle off'} | ${s.clips} | ${s.boundaries} | ${f(s.dipP50)} | ${f(s.stopShare)} | ${f(s.troughP50, 0)} / ${f(s.troughP75, 0)} | ${f(s.minimaPerS)} | ${f(s.deepPerS, 3)} | ${f(s.still)} | ${f(s.accKeyRatio)} | ${f(s.accP99, 1)} | ${f(s.pjP50, 0)} | ${f(s.aujP50, 1)} | ${f(s.spreadP50, 0)} | ${f(rs.reduce((a, r) => a + r.durMs, 0) / rs.length / 1000, 2)} |`);
    }
  }
  if (Object.keys(realRef).length) {
    const r = realRef;
    L.push(`| real takes (sigma 4, at their minima) | | ${r.clips ?? ''} | ${r.boundaries ?? ''} | ${f(r.dipP50 ?? NaN)} | ${f(r.stopShare ?? NaN)} | ${f(r.troughP50 ?? NaN, 0)} / ${f(r.troughP75 ?? NaN, 0)} | ${f(r.minimaPerS ?? NaN)} | ${f(r.deepPerS ?? NaN, 3)} | ${f(r.still ?? NaN)} | n/a | ${f(r.accP99 ?? NaN, 1)} | ${f(r.pjP50 ?? NaN, 0)} | ${f(r.aujP50 ?? NaN, 1)} | ${f(r.spreadP50 ?? NaN, 0)} | |`);
  }
  L.push('', '| arm | ' + STOP_KINDS.map((k) => `${k} keys: n, share stopped (< 0.1)`).join(' | ') + ' | clips changed |', '|---|' + STOP_KINDS.map(() => '---').join('|') + '|---|');
  for (const [name, rs] of arms) L.push(`| ${name} | ${STOP_KINDS.map((k) => { const s = stopShare(rs, k); return `${s.n}, ${f(s.share)}`; }).join(' | ')} | ${name === 'B' ? rows.filter((r) => r.a.hash !== r.b!.hash).length + ' / ' + rows.length : ''} |`);
  return L.join('\n');
}

if (argv.includes('--real')) {
  const index = JSON.parse(readFileSync('data/motionlib/index.json', 'utf8')) as { clips: { id: string; label: string }[] };
  const tracks = JSON.parse(gunzipSync(readFileSync('data/motionlib/tracks.json.gz')).toString('utf8'));
  const { trackToClip } = await import('../src/humanoid/realism/v2.js');
  const rows: BeatFlow[] = [];
  for (const c of index.clips) {
    const tr = tracks[c.id];
    if (!tr) continue;
    try { rows.push(flowOfPositions(flowPositions({ ...trackToClip(tr, c.label), recorded: true }), 4)); } catch (e) { console.error('real', c.id, (e as Error).message); }
  }
  const s = summarizeFlow(rows);
  const round = Object.fromEntries(Object.entries(s).map(([k, v]) => [k, Math.round(v * 1000) / 1000]));
  console.log(JSON.stringify(round));
  if (val('--out')) writeFileSync(val('--out')!, JSON.stringify(round));
} else if (val('--report')) {
  const rows = val('--report')!.split(',').flatMap((p) => JSON.parse(readFileSync(p, 'utf8')) as Row[]);
  console.log(flowTable(rows));
} else if (val('--labels')) {
  const envA = JSON.parse(val('--env-a') ?? '{}') as Record<string, string>;
  const envB = val('--env-b') ? (JSON.parse(val('--env-b')!) as Record<string, string>) : undefined;
  const [si, sn] = (val('--shard') ?? '0/1').split('/').map(Number);
  const max = Number(val('--max') ?? Infinity);
  const rows: Row[] = [];
  let k = 0;
  for (const l of val('--labels')!.split(',')) {
    const fl = JSON.parse(readFileSync(`${OUT}/${l}/results.json`, 'utf8')) as { meta: { env?: Record<string, string> }; runs: { key: string; route?: { staged?: string[]; anchor?: string } }[] };
    for (const r of fl.runs) {
      if (r.route?.staged?.length || r.route?.anchor) continue;
      const p = `${OUT}/${l}/decisions/${r.key.replace(/[^\w@-]/g, '_')}.json`;
      if (!existsSync(p)) continue;
      if (k++ % sn !== si) continue;
      if (rows.length >= max) break;
      const d = JSON.parse(readFileSync(p, 'utf8')) as SequenceDecision;
      const base = compileEnv(fl.meta.env);
      try {
        const a = measure(d, { ...base, ...envA });
        rows.push({ label: l, key: r.key, a, ...(envB ? { b: measure(d, { ...base, ...envB }) } : {}) });
      } catch (e) { console.error(`${l}:${r.key} ERROR ${(e as Error).message.slice(0, 160)}`); }
    }
  }
  if (val('--out')) writeFileSync(val('--out')!, JSON.stringify(rows));
  console.log(flowTable(rows));
} else {
  console.log('usage: --labels l1,l2 [--env-a json] [--env-b json] [--shard i/n] [--out rows.json] | --report rows.json,... | --real');
}
