// Action timing metrics (docs/gen-bench.md "Action timing", src/humanoid/judge/timing.ts): the phase timing of
// strikes against gentle gestures, on real mocap and on the saved generic decisions of bench labels.
//
//   npx tsx scripts/action-timing-metrics.ts --real --bvh-dir out/mocap-raw/cmu,out/mocap-raw/cmu2,... [--out real.json]
//        strikes, kicks and throws from the takes in REAL_TAKES found in those dirs (retargeted at 60 Hz), gentle
//        gestures from the motionlib takes (data/motionlib); aggregates only
//   npx tsx scripts/action-timing-metrics.ts --labels q13-h1,... [--env-a '{}'] [--env-b '{"HUMANOID_X":"1"}']
//        [--shard 0/4] [--out rows.json]   forceful beats (beat-effort.ts) and the rest, A | B
//   npx tsx scripts/action-timing-metrics.ts --report rows0.json,... [--real real.json]   merge shards, print the table
//
// Takes: CMU Graphics Lab Motion Capture Database ("The data used in this project was obtained from mocap.cs.cmu.edu.
// The database was created with funding from NSF EIA-0196217.") and the Bandai Namco Research Motion Dataset 1
// ((c) 2022 Bandai Namco Research Inc., CC BY-NC 4.0). Only aggregate statistics are written.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { compileWithEdits } from '../src/humanoid/critic/edits.js';
import { beatEfforts } from '../src/humanoid/beat-effort.js';
import { STROKE_KEYS, clipTimingTrack, standingAt, strokeMetrics, strokesOf, type Stroke, type StrokeKey } from '../src/humanoid/judge/timing.js';
import { quant } from '../src/humanoid/judge/weight.js';
import type { HumanoidClip, JointName, SequenceDecision } from '../src/humanoid/types.js';

const argv = process.argv.slice(2);
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const OUT = 'out/bench';

/** Real takes: file -> group. strike: hand strokes; kick: ankle strokes; throw: hand strokes. */
export const REAL_TAKES: Record<string, 'strike' | 'kick' | 'throw' | 'strike+kick'> = {
  '143_23.bvh': 'strike', '141_14.bvh': 'strike+kick', '13_17.bvh': 'strike', '13_18.bvh': 'strike', '14_01.bvh': 'strike', '14_02.bvh': 'strike', '14_03.bvh': 'strike',
  '02_05.bvh': 'strike', '76_01.bvh': 'strike', '144_13.bvh': 'strike', '144_14.bvh': 'strike', '144_20.bvh': 'strike', '144_21.bvh': 'strike',
  '135_01.bvh': 'strike', '135_02.bvh': 'strike', '135_03.bvh': 'strike', '135_05.bvh': 'strike', '135_06.bvh': 'strike', '135_09.bvh': 'strike', '135_10.bvh': 'strike',
  '79_88.bvh': 'strike', '76_05.bvh': 'strike', '79_01.bvh': 'strike', '62_07.bvh': 'strike',
  'dataset-1_punch_normal_001.bvh': 'strike', 'dataset-1_punch_normal_002.bvh': 'strike', 'dataset-1_slash_normal_001.bvh': 'strike', 'dataset-1_slash_normal_002.bvh': 'strike',
  '143_24.bvh': 'kick', '135_04.bvh': 'kick', '135_07.bvh': 'kick', '135_11.bvh': 'kick', 'dataset-1_kick_normal_001.bvh': 'kick',
  '124_01.bvh': 'throw', '124_09.bvh': 'throw', '124_12.bvh': 'throw', '141_10.bvh': 'throw',
};
const GENTLE_LABELS = /^(wave|bye|byebye|guide|call|respond|talk_gesture|raise|direct_traffic|shrug|give_directions|point)/;

type Row = { group: string; s: Stroke };
const f = (x: number, d = 0) => (Number.isFinite(x) ? x.toFixed(d) : 'n/a');
const DIG: Partial<Record<StrokeKey, number>> = { vPeak: 2, peakMean: 2, tPk: 2, len: 2, prepRatio: 2, load: 2, recRatio: 2, past: 1, back: 1, drop: 1, stanceW: 0, stagger: 0, pelvisYaw: 0, chestYaw: 0, lean: 0 };
const stat = (ss: Stroke[], k: StrokeKey) => {
  if (k === 'load') { const xs = ss.filter((s) => s.prep > 0); return { p50: xs.length ? xs.reduce((a, s) => a + s.load, 0) / xs.length : NaN, p25: NaN, p75: NaN }; }
  const xs = ss.map((s) => s[k]);
  return { p50: quant(xs, 0.5), p25: quant(xs, 0.25), p75: quant(xs, 0.75) };
};

function table(groups: [string, Stroke[]][]): string {
  const L = [`| metric (p50; p25..p75) | ${groups.map(([g, ss]) => `${g} (${ss.length})`).join(' | ')} |`, `|---|${groups.map(() => '---').join('|')}|`];
  for (const k of STROKE_KEYS) L.push(`| ${k} | ${groups.map(([, ss]) => { const s = stat(ss, k); const d = DIG[k] ?? 0; return k === 'load' ? f(s.p50, 2) : `${f(s.p50, d)} (${f(s.p25, d)}..${f(s.p75, d)})`; }).join(' | ')} |`);
  return L.join('\n');
}
const aggregate = (groups: [string, Stroke[]][]) => Object.fromEntries(groups.map(([g, ss]) => [g, { n: ss.length, ...Object.fromEntries(STROKE_KEYS.map((k) => { const s = stat(ss, k); return [k, [s.p25, s.p50, s.p75].map((x) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null))]; })) }]));

/** Strokes of a real take's limb that are its strikes: peak >= max(minV, rel x the take's largest peak), standing. */
function realStrokes(clip: HumanoidClip, limbs: JointName[], minV: number, rel: number): Stroke[] {
  const T = clipTimingTrack(clip, 1.5);
  const out: Stroke[] = [];
  for (const limb of limbs) {
    const all = strokesOf(T, limb, 0.3);
    if (!all.length) continue;
    const vmax = Math.max(...all.map((s) => T.speed[limb][s.pk]));
    all.forEach((s, k) => { const vp = T.speed[limb][s.pk]; if (vp >= Math.max(minV, rel * vmax) && standingAt(T, s.pk)) out.push(strokeMetrics(T, limb, all, k)); });
  }
  return out;
}

if (argv.includes('--real') && !val('--report')) {
  const { parseBvh, deadJoints } = await import('../src/humanoid/mocap/bvh.js');
  const { retargetBvh } = await import('../src/humanoid/mocap/retarget.js');
  const dirs = (val('--bvh-dir') ?? 'out/mocap-raw/cmu,out/mocap-raw/cmu2,out/mocap-raw/cmu3,out/mocap-raw/bandai').split(',');
  const groups: Record<string, Stroke[]> = { strike: [], kick: [], throw: [], gentle: [] };
  const used: string[] = [];
  for (const [file, g] of Object.entries(REAL_TAKES)) {
    const p = dirs.map((d) => join(d, file)).find((x) => existsSync(x));
    if (!p) { console.error('missing', file); continue; }
    try {
      const bvh = parseBvh(readFileSync(p, 'utf8'));
      const dead = deadJoints(bvh);
      const { clip } = retargetBvh(bvh, { fps: 60, endS: Math.min(60, bvh.frames.length * bvh.frameTime) });
      const rc = { ...clip, recorded: true } as HumanoidClip;
      const counts: string[] = [];
      const mine: Stroke[] = [];
      if (g === 'strike' || g === 'strike+kick' || g === 'throw') { const ss = realStrokes(rc, ['l_wrist', 'r_wrist'], 2.5, 0.5); groups[g === 'throw' ? 'throw' : 'strike'].push(...ss); mine.push(...ss); counts.push(`${g === 'throw' ? 'throw' : 'strike'} ${ss.length}`); }
      if ((g === 'kick' || g === 'strike+kick') && !dead.some((j) => /Leg|Foot/.test(j))) { const ss = realStrokes(rc, ['l_ankle', 'r_ankle'], 2.5, 0.5); groups.kick.push(...ss); if (g === 'kick') mine.push(...ss); counts.push(`kick ${ss.length}`); }
      used.push(file);
      const q = (k: StrokeKey) => f(quant(mine.map((s) => s[k]), 0.5), k === 'vPeak' ? 2 : 0);
      console.error(file, counts.join(', '), mine.length ? `| dur ${q('dur')} vPeak ${q('vPeak')} rec ${q('rec')} still ${q('still')} back ${q('back')} pelvisYaw ${q('pelvisYaw')} chestYaw ${q('chestYaw')} drop ${q('drop')} W ${q('stanceW')} stag ${q('stagger')} lagP ${q('lagPelvis')} lagS ${q('lagShoulder')}` : '');
    } catch (e) { console.error('real', file, (e as Error).message); }
  }
  const index = JSON.parse(readFileSync('data/motionlib/index.json', 'utf8')) as { clips: { id: string; label: string }[] };
  const tracks = JSON.parse(gunzipSync(readFileSync('data/motionlib/tracks.json.gz')).toString('utf8'));
  const { trackToClip } = await import('../src/humanoid/realism/v2.js');
  let gentleTakes = 0;
  for (const c of index.clips) {
    if (!GENTLE_LABELS.test(c.label) || !tracks[c.id]) continue;
    const clip = { ...trackToClip(tracks[c.id], c.label), recorded: true } as HumanoidClip;
    const T = clipTimingTrack(clip, 1.5);
    for (const limb of ['l_wrist', 'r_wrist'] as JointName[]) { const all = strokesOf(T, limb, 0.5); all.forEach((s, k) => { if (standingAt(T, s.pk)) groups.gentle.push(strokeMetrics(T, limb, all, k)); }); }
    gentleTakes++;
  }
  const G = Object.entries(groups) as [string, Stroke[]][];
  console.log(table(G));
  console.log(`\ntakes: ${used.length} strike / kick / throw, ${gentleTakes} gentle`);
  if (val('--out')) writeFileSync(val('--out')!, JSON.stringify(aggregate(G)));
} else if (val('--report')) {
  const rows = val('--report')!.split(',').flatMap((p) => JSON.parse(readFileSync(p, 'utf8')) as { a: Row[]; b?: Row[] }[]);
  const by = (arm: 'a' | 'b', g: string) => rows.flatMap((r) => (r[arm] ?? []).filter((x) => x.group === g).map((x) => x.s));
  const cols: [string, Stroke[]][] = [];
  for (const g of ['strike', 'load', 'recover', 'plain']) { cols.push([`A ${g}`, by('a', g)]); if (rows.some((r) => r.b)) cols.push([`B ${g}`, by('b', g)]); }
  console.log(table(cols));
  if (val('--real')) {
    const R = JSON.parse(readFileSync(val('--real')!, 'utf8')) as Record<string, Record<string, number[] | number>>;
    console.log('\nreal:', Object.entries(R).map(([g, v]) => `${g} n=${v.n} dur ${(v.dur as number[])[1]} vPeak ${(v.vPeak as number[])[1]}`).join('; '));
  }
  console.log(`\nclips ${rows.length}; strike beats A ${by('a', 'strike').length}${rows.some((r) => r.b) ? ` B ${by('b', 'strike').length}` : ''}`);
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
  const out: { label: string; key: string; a: Row[]; b?: Row[] }[] = [];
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
        const a = withEnv({ ...base, ...envA }, () => beatRows(d));
        out.push({ label: l, key: r.key, a, ...(envB ? { b: withEnv({ ...base, ...envB }, () => beatRows(d)) } : {}) });
      } catch (e) { console.error(`${l}:${r.key} ERROR ${(e as Error).message.slice(0, 160)}`); }
    }
  }
  if (val('--out')) writeFileSync(val('--out')!, JSON.stringify(out));
  const by = (arm: 'a' | 'b', g: string) => out.flatMap((r) => (r[arm] ?? []).filter((x) => x.group === g).map((x) => x.s));
  const cols: [string, Stroke[]][] = [];
  for (const g of ['strike', 'load', 'recover', 'plain']) { cols.push([`A ${g}`, by('a', g)]); if (envB) cols.push([`B ${g}`, by('b', g)]); }
  console.log(table(cols));
} else if (import.meta.url === `file://${process.argv[1]}`) {
  console.log('usage: --real [--bvh-dir d1,d2] [--out real.json] | --labels l1,l2 [--env-a json] [--env-b json] [--shard i/n] [--out rows.json] | --report rows.json,...');
}

/**
 * Per beat of a generic clip: its main stroke (a wrist's, an ankle's for a leg strike): the one that overlaps most the
 * beat's move, from the end of the previous beat's keys to its own arrival (its last key that is not a hold), shifted by
 * half the limb's overlap lag (the faster of two that overlap about as much);
 * a stroke counts for one beat only; standing only.
 */
export function beatRows(d: SequenceDecision): Row[] {
  const clip = compileWithEdits(d) as HumanoidClip & { lagMs?: Record<string, number> };
  const eff = beatEfforts(d);
  const T = clipTimingTrack(clip, 1);
  const lagOf = (limb: JointName) => Math.max(0, clip.lagMs?.[limb] ?? 0);
  const rows: Row[] = [];
  const strokes: Record<string, ReturnType<typeof strokesOf>> = {};
  for (const limb of ['l_wrist', 'r_wrist', 'l_ankle', 'r_ankle'] as JointName[]) strokes[limb] = strokesOf(T, limb, 0.3);
  const used = new Set<string>();
  [...d.beats].sort((a, b) => a.beatIndex - b.beatIndex).forEach((b) => {
    const ks = clip.keys.filter((x) => x.beatIndex === b.beatIndex);
    if (!ks.length) return;
    const before = clip.keys.filter((x) => x.beatIndex >= 0 && x.beatIndex < b.beatIndex);
    const t0 = before.length ? before[before.length - 1].tMs : 0;
    const moving = ks.filter((x) => x.kind !== 'hold');
    const tEnd = (moving.length ? moving[moving.length - 1] : ks[0]).tMs;
    const ef = eff.get(b.beatIndex)!;
    const limbs: JointName[] = ef.limb === 'leg' ? ['l_ankle', 'r_ankle'] : b.hand === 'left' ? ['l_wrist'] : b.hand === 'right' ? ['r_wrist'] : ['l_wrist', 'r_wrist'];
    // the stroke that overlaps the beat's move (shifted by half the limb's lag: the lag is a smoothing, not a delay) most
    let best: { limb: JointName; k: number; v: number; o: number } | undefined;
    for (const limb of limbs) strokes[limb].forEach((s, k) => {
      const a = t0 + lagOf(limb) / 2, z = tEnd + lagOf(limb) / 2, on = (s.on * 1000) / 60, end = (s.end * 1000) / 60;
      const o = Math.min(z, end) - Math.max(a, on), v = T.speed[limb][s.pk];
      if (o > 0.3 * (end - on) && !used.has(`${limb}:${k}`) && (!best || o > best.o + 50 || (o > best.o - 50 && v > best.v))) best = { limb, k, v, o };
    });
    if (!best || !standingAt(T, strokes[best.limb][best.k].pk)) return;
    used.add(`${best.limb}:${best.k}`);
    rows.push({ group: ef.role, s: strokeMetrics(T, best.limb, strokes[best.limb], best.k) });
  });
  return rows;
}
