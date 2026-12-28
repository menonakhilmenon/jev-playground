// Hand path metrics (docs/gen-bench.md "Hand paths", src/humanoid/judge/handpath.ts): how straight the hand's path is
// in the body, whether it goes across first and then up / down, and when the elbow extends, on real mocap and on the
// saved generic decisions of bench labels.
//
//   npx tsx scripts/hand-path-metrics.ts --real [--bvh-dir out/mocap-raw/cmu,...] [--out real.json]
//        gestures and reaches from the motionlib takes (data/motionlib), strikes from the CMU / Bandai takes the action
//        timing pass used (scripts/action-timing-metrics.ts REAL_TAKES) and the motionlib punch / box / swat takes;
//        aggregates only
//   npx tsx scripts/hand-path-metrics.ts --labels q13-h1,... [--env-a '{}'] [--env-b '{"HUMANOID_X":"1"}'] [--shard 0/4]
//        [--out rows.json]   strokes of generic clips, split by the beat's effort role (beat-effort.ts) at the peak
//   npx tsx scripts/hand-path-metrics.ts --report rows0.json,... [--real real.json]   merge shards, print the table
//
// Takes: CMU Graphics Lab Motion Capture Database ("The data used in this project was obtained from mocap.cs.cmu.edu.
// The database was created with funding from NSF EIA-0196217.") and the Bandai Namco Research Motion Dataset 1
// ((c) 2022 Bandai Namco Research Inc., CC BY-NC 4.0). Only aggregate statistics are written.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { compileWithEdits } from '../src/humanoid/critic/edits.js';
import { beatEfforts } from '../src/humanoid/beat-effort.js';
import { beatAt } from '../src/humanoid/sample.js';
import { HANDPATH_KEYS, clipHandStrokes, summarizeHandStrokes, type HandFrame, type HandPathKey, type HandStroke } from '../src/humanoid/judge/handpath.js';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';

const argv = process.argv.slice(2);
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const OUT = 'out/bench';

/** The strike takes of the action timing pass (scripts/action-timing-metrics.ts REAL_TAKES, strike and strike+kick). */
const STRIKE_TAKES = ['143_23', '141_14', '13_17', '13_18', '14_01', '14_02', '14_03', '02_05', '76_01', '144_13', '144_14', '144_20', '144_21', '135_01', '135_02', '135_03', '135_05', '135_06', '135_09', '135_10', '79_88', '76_05', '79_01', '62_07', 'dataset-1_punch_normal_001', 'dataset-1_punch_normal_002', 'dataset-1_slash_normal_001', 'dataset-1_slash_normal_002'].map((x) => x + '.bvh');
const GESTURE_LABELS = /^(wave|bye|byebye|guide|call|respond|talk_gesture|raise|direct_traffic|shrug|give_directions|point|high_five|shake_hands|argue|drink|groom|put_on_hat|pay|write_board|phone|stretch|peekaboo|flex)/;
const STRIKE_LABELS = /^(punch|box|swat)$/;

type Row = { group: string; frame: HandFrame; s: HandStroke };
const f = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : 'n/a');
const DIG: Partial<Record<HandPathKey, number>> = { dur: 0, elbowLag: 0 };

function table(cols: [string, HandStroke[]][]): string {
  const S = cols.map(([g, ss]) => [g, summarizeHandStrokes(ss)] as const);
  const L = [`| metric (p50; p25..p75) | ${S.map(([g, s]) => `${g} (${s.n})`).join(' | ')} |`, `|---|${S.map(() => '---').join('|')}|`];
  for (const k of HANDPATH_KEYS) L.push(`| ${k} | ${S.map(([, s]) => `${f(s.p50[k], DIG[k] ?? 2)} (${f(s.p25[k], DIG[k] ?? 2)}..${f(s.p75[k], DIG[k] ?? 2)})`).join(' | ')} |`);
  L.push(`| ratio p90 / dev p90 / absSync p90 | ${S.map(([, s]) => `${f(s.p90.ratio)} / ${f(s.p90.dev)} / ${f(s.p90.absSync)}`).join(' | ')} |`);
  return L.join('\n');
}
const aggregate = (cols: [string, HandStroke[]][]) => Object.fromEntries(cols.map(([g, ss]) => { const s = summarizeHandStrokes(ss); return [g, { n: s.n, ...Object.fromEntries(HANDPATH_KEYS.map((k) => [k, [s.p25[k], s.p50[k], s.p75[k], s.p90[k]].map((x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null))])) }]; }));

if (argv.includes('--real') && !val('--report')) {
  const { parseBvh } = await import('../src/humanoid/mocap/bvh.js');
  const { retargetBvh } = await import('../src/humanoid/mocap/retarget.js');
  const dirs = (val('--bvh-dir') ?? 'out/mocap-raw/cmu,out/mocap-raw/cmu2,out/mocap-raw/cmu3,out/mocap-raw/bandai').split(',');
  const groups: Record<string, HandStroke[]> = { 'real gesture body': [], 'real strike body': [], 'real gesture world': [], 'real strike world': [] };
  const fast = (ss: HandStroke[]) => { const vmax = Math.max(0, ...ss.map((s) => s.vPeak)); return ss.filter((s) => s.vPeak >= Math.max(1.5, 0.5 * vmax)); };
  let takes = 0;
  for (const file of STRIKE_TAKES) {
    const p = dirs.map((d) => join(d, file)).find((x) => existsSync(x));
    if (!p) { console.error('missing', file); continue; }
    try {
      const bvh = parseBvh(readFileSync(p, 'utf8'));
      const { clip } = retargetBvh(bvh, { fps: 60, endS: Math.min(60, bvh.frames.length * bvh.frameTime) });
      const ss = clipHandStrokes({ ...clip, recorded: true } as HumanoidClip, 1.5);
      // a take's strikes: its fast strokes (>= 1.5 m/s and half the take's fastest)
      for (const fm of ['body', 'world'] as const) groups[`real strike ${fm}`].push(...fast(ss[fm]));
      takes++;
    } catch (e) { console.error('real', file, (e as Error).message); }
  }
  const index = JSON.parse(readFileSync('data/motionlib/index.json', 'utf8')) as { clips: { id: string; label: string }[] };
  const tracks = JSON.parse(gunzipSync(readFileSync('data/motionlib/tracks.json.gz')).toString('utf8'));
  const { trackToClip } = await import('../src/humanoid/realism/v2.js');
  let gest = 0;
  for (const c of index.clips) {
    const g = GESTURE_LABELS.test(c.label) ? 'gesture' : STRIKE_LABELS.test(c.label) ? 'strike' : undefined;
    if (!g || !tracks[c.id]) continue;
    const ss = clipHandStrokes({ ...trackToClip(tracks[c.id], c.label), recorded: true } as HumanoidClip, 1.5);
    for (const fm of ['body', 'world'] as const) groups[`real ${g} ${fm}`].push(...(g === 'strike' ? fast(ss[fm]) : ss[fm]));
    if (g === 'strike') takes++; else gest++;
  }
  const G = Object.entries(groups) as [string, HandStroke[]][];
  console.log(table(G));
  console.log(`\ntakes: ${takes} strike, ${gest} gesture`);
  if (val('--out')) writeFileSync(val('--out')!, JSON.stringify(aggregate(G)));
} else if (val('--report')) {
  const rows = val('--report')!.split(',').flatMap((p) => JSON.parse(readFileSync(p, 'utf8')) as { a: Row[]; b?: Row[]; ha?: string; hb?: string }[]);
  console.log(report(rows));
  if (val('--real')) {
    const R = JSON.parse(readFileSync(val('--real')!, 'utf8')) as Record<string, Record<string, (number | null)[] | number>>;
    console.log('\n' + Object.entries(R).map(([g, v]) => `${g} n=${v.n}: ${HANDPATH_KEYS.map((k) => `${k} ${(v[k] as number[])[1]}`).join(', ')}`).join('\n'));
  }
} else if (val('--labels')) {
  const envA = JSON.parse(val('--env-a') ?? '{}') as Record<string, string>;
  const envB = val('--env-b') ? (JSON.parse(val('--env-b')!) as Record<string, string>) : undefined;
  const [si, sn] = (val('--shard') ?? '0/1').split('/').map(Number);
  const compileEnv = (env: Record<string, string> | undefined) => Object.fromEntries(Object.entries(env ?? {}).filter(([k]) => /^HUMANOID_|^REAL_MOTION$|^TIMELINE$/.test(k)));
  const withEnv = <T,>(env: Record<string, string>, fn: () => T): T => {
    const old: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(env)) { old[k] = process.env[k]; process.env[k] = v; }
    try { return fn(); } finally { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
  };
  const out: { label: string; key: string; a: Row[]; b?: Row[]; ha: string; hb?: string }[] = [];
  let k = 0;
  for (const l of val('--labels')!.split(',')) {
    const fl = JSON.parse(readFileSync(`${OUT}/${l}/results.json`, 'utf8')) as { meta: { env?: Record<string, string> }; runs: { key: string; route?: { staged?: string[]; anchor?: string } }[] };
    for (const r of fl.runs) {
      if (r.route?.staged?.length) continue;
      const p = `${OUT}/${l}/decisions/${r.key.replace(/[^\w@-]/g, '_')}.json`;
      if (!existsSync(p)) continue;
      if (k++ % sn !== si) continue;
      const d = JSON.parse(readFileSync(p, 'utf8')) as SequenceDecision;
      const base = compileEnv(fl.meta.env);
      try {
        const a = withEnv({ ...base, ...envA }, () => clipRows(d));
        const b = envB ? withEnv({ ...base, ...envB }, () => clipRows(d)) : undefined;
        out.push({ label: l, key: r.key, a: a.rows, ha: a.hash, ...(b ? { b: b.rows, hb: b.hash } : {}) });
      } catch (e) { console.error(`${l}:${r.key} ERROR ${(e as Error).message.slice(0, 160)}`); }
    }
  }
  if (val('--out')) writeFileSync(val('--out')!, JSON.stringify(out));
  console.log(report(out));
} else if (import.meta.url === `file://${process.argv[1]}`) {
  console.log('usage: --real [--bvh-dir d1,d2] [--out real.json] | --labels l1,l2 [--env-a json] [--env-b json] [--shard i/n] [--out rows.json] | --report rows.json,...');
}

function report(rows: { a: Row[]; b?: Row[]; ha?: string; hb?: string }[]): string {
  const by = (arm: 'a' | 'b', g: string, fm: HandFrame, only?: boolean) => rows.filter((r) => !only || r.ha !== r.hb).flatMap((r) => (r[arm] ?? []).filter((x) => x.group === g && (x.frame ?? 'body') === fm).map((x) => x.s));
  const hasB = rows.some((r) => r.b);
  const L: string[] = [];
  for (const fm of ['body', 'world'] as const) {
    const cols: [string, HandStroke[]][] = [];
    for (const g of ['strike', 'plain']) { cols.push([`A ${g} ${fm}`, by('a', g, fm)]); if (hasB) cols.push([`B ${g} ${fm}`, by('b', g, fm)]); }
    L.push(table(cols), '');
  }
  L.push(`clips ${rows.length}${hasB ? `; changed ${rows.filter((r) => r.ha !== r.hb).length}` : ''}`);
  return L.join('\n');
}

/** A generic clip's hand strokes, each with its beat's effort role at the peak (strike / load -> strike, else plain). */
export function clipRows(d: SequenceDecision): { rows: Row[]; hash: string } {
  const clip = compileWithEdits(d) as HumanoidClip;
  const eff = beatEfforts(d);
  const { id: _id, ...rest } = clip as { id: string };
  const s = JSON.stringify(rest);
  let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  const ss = clipHandStrokes(clip, 1);
  const rows = (['body', 'world'] as const).flatMap((fm) => ss[fm].map((st): Row => {
    const role = eff.get(beatAt(clip, st.pk))?.role;
    return { group: role === 'strike' || role === 'load' ? 'strike' : 'plain', frame: fm, s: st };
  }));
  return { rows, hash: (h >>> 0).toString(16) };
}
