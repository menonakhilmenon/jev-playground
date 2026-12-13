// Jitter metric runs (docs/jitter.md).
//   npx tsx scripts/jitter-eval.ts real                       real mocap (174 takes) -> out/jitter/real.json
//   npx tsx scripts/jitter-eval.ts clips <run.json...> [--as-is] [--fps 30] [--json out]
//        per clip summary; recompiles the decision with the current engine unless --as-is (the saved clip)
//   npx tsx scripts/jitter-eval.ts attrib <run.json...> [--json out]
//        layer attribution: the same decision re-sampled / re-compiled with one layer off at a time
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import { compileClipDetailed, type CompileOptions, type CompiledClip } from '../src/humanoid/compile.js';
import { registerCustomPose } from '../src/humanoid/poses.js';
import { sampleClip, type LaggedClip } from '../src/humanoid/sample.js';
import { trackToClip } from '../src/humanoid/realism/v2.js';
import { findPops, jitterStats, jitterSummary, sampleFrames, type JitterCell, type JitterStats } from '../src/humanoid/quality/jitter.js';

const argv = process.argv.slice(2);
const cmd = argv[0];
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const has = (f: string) => argv.includes(f);
const files = argv.slice(1).filter((a) => /\.json(#.*)?$/.test(a) && a !== val('--json'));
const OUT = 'out/jitter';
mkdirSync(OUT, { recursive: true });
const FPS = Number(val('--fps') ?? 30);

export const KEYS = ['all', 'trunk', 'head', 'arms', 'wrists', 'legs', 'ankles', 'root', 'headPos', 'hands', 'feet'] as const;
const f = (x: number, d = 3) => (Number.isFinite(x) ? x.toFixed(d) : '-');
const median = (xs: number[]) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN; };
const q = (xs: number[], p: number) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.round(p * (s.length - 1))] : NaN; };

function realStats(): Record<string, { label: string; dance: boolean; s: Record<string, JitterCell> }> {
  const idx = JSON.parse(readFileSync('data/motionlib/index.json', 'utf8')) as { clips: { id: string; label: string }[] };
  const tracks = JSON.parse(gunzipSync(readFileSync('data/motionlib/tracks.json.gz')).toString()) as Record<string, Parameters<typeof trackToClip>[0]>;
  const out: Record<string, { label: string; dance: boolean; s: Record<string, JitterCell> }> = {};
  for (const c of idx.clips) {
    const t = tracks[c.id];
    if (!t) continue;
    const clip: HumanoidClip = { ...trackToClip(t), recorded: true };
    out[c.id] = { label: c.label, dance: /danc/i.test(c.id + c.label), s: jitterSummary(jitterStats(clip, { fps: FPS })) };
  }
  return out;
}

/** A run JSON ({ decision, clip }) or a decisions file ({ entries: [{ prompt, decision }] }; `file#i` picks one). */
export function loadRuns(arg: string): { decision: SequenceDecision; clip?: CompiledClip; name: string }[] {
  const [p, pick] = arg.split('#');
  const r = JSON.parse(readFileSync(p, 'utf8'));
  const base = p.split('/').pop()!.replace(/\.json$/, '');
  if (r.entries && typeof r.entries === 'object') {
    const all = (Object.values(r.entries) as { prompt: string; decision: SequenceDecision }[]).map((e, i) => ({ decision: e.decision, name: `${i}_${e.prompt.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 28)}` }));
    return pick ? pick.split(',').map((i) => all[Number(i)]) : all;
  }
  return [{ decision: r.decision, clip: r.clip, name: base }];
}
export function compileRun(d: SequenceDecision, opts: CompileOptions = {}): CompiledClip {
  for (const b of d.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp);
  return compileClipDetailed(d, opts).clip;
}

function table(rows: { name: string; s: Record<string, JitterCell> }[], metric: keyof JitterCell, d = 3): string[] {
  const md = [`| clip | ${KEYS.join(' | ')} |`, `|---|${KEYS.map(() => '---').join('|')}|`];
  for (const r of rows) md.push(`| ${r.name} | ${KEYS.map((k) => f(r.s[k]?.[metric], d)).join(' | ')} |`);
  return md;
}

function realRef(): Record<string, JitterCell> | undefined {
  const p = `${OUT}/real.json`;
  if (!existsSync(p)) return undefined;
  const r = JSON.parse(readFileSync(p, 'utf8')) as Record<string, { s: Record<string, JitterCell> }>;
  const v = Object.values(r);
  const ref: Record<string, JitterCell> = {};
  for (const k of KEYS) {
    const cell = {} as JitterCell;
    for (const m of Object.keys(v[0].s.all) as (keyof JitterCell)[]) cell[m] = median(v.map((x) => x.s[k][m]));
    ref[k] = cell;
  }
  return ref;
}

const METRICS: [keyof JitterCell, number][] = [['hfFrac', 3], ['hfRms', 2], ['revPerS', 2], ['jerkP95', 0], ['jumpP99', 1]];

if (cmd === 'real') {
  const r = realStats();
  writeFileSync(`${OUT}/real.json`, JSON.stringify(r));
  const v = Object.values(r);
  const md = ['# Real mocap jitter (174 takes, 30 fps)', ''];
  for (const [m, d] of METRICS) {
    md.push(`## ${m} (p25 / median / p75)`, '', `| set | ${KEYS.join(' | ')} |`, `|---|${KEYS.map(() => '---').join('|')}|`);
    for (const [name, xs] of [['all', v], ['dance', v.filter((x) => x.dance)]] as const)
      md.push(`| ${name} (${xs.length}) | ${KEYS.map((k) => `${f(q(xs.map((x) => x.s[k][m]), 0.25), d)} / ${f(median(xs.map((x) => x.s[k][m])), d)} / ${f(q(xs.map((x) => x.s[k][m]), 0.75), d)}`).join(' | ')} |`);
    md.push('');
  }
  writeFileSync(`${OUT}/real.md`, md.join('\n'));
  console.log(md.join('\n'));
} else if (cmd === 'clips') {
  const rows: { name: string; s: Record<string, JitterCell> }[] = [];
  for (const { decision, clip, name } of files.flatMap(loadRuns)) {
    const c = has('--as-is') && clip ? clip : compileRun(decision);
    // pops per second at the dashboard's 60 fps (velocity steps; docs/jitter.md)
    const pops = findPops(sampleFrames(c, 60).s, 60);
    const big = pops.filter((p) => p.jump >= 150).length;
    rows.push({ name, s: jitterSummary(jitterStats(c, { fps: FPS })), pops60: pops.length / (c.durationMs / 1000), bigPops60: big / (c.durationMs / 1000) } as never);
  }
  const ref = realRef();
  if (ref) rows.push({ name: '**mocap median**', s: ref });
  const md: string[] = [];
  for (const [m, d] of METRICS) md.push(`### ${m}`, '', ...table(rows, m, d), '');
  console.log(md.join('\n'));
  if (val('--json')) writeFileSync(val('--json')!, JSON.stringify(rows, null, 1));
} else if (cmd === 'attrib') {
  // sample-time toggles: strip a layer from a copy of the compiled clip; compile-time: CompileOptions
  type Variant = { name: string; clip: (d: SequenceDecision, base: CompiledClip) => HumanoidClip; anatomy?: boolean };
  const strip = (base: CompiledClip, k: keyof LaggedClip): HumanoidClip => { const c = { ...base } as LaggedClip; delete c[k]; return c; };
  const variants: Variant[] = [
    { name: 'full', clip: (_d, b) => b },
    { name: '-anatomy(sample)', clip: (_d, b) => ({ ...b }), anatomy: false },
    { name: '-secondary', clip: (_d, b) => strip(b, 'secondary') },
    { name: '-idle', clip: (_d, b) => strip(b, 'idle') },
    { name: '-lively(sample)', clip: (_d, b) => strip(b, 'lively') },
    { name: '-style(sample)', clip: (_d, b) => strip(b, 'style') },
    { name: '-lag', clip: (_d, b) => strip(b, 'lagMs') },
    { name: '-real', clip: (_d, b) => strip(b, 'real') },
    { name: 'keys only', clip: (_d, b) => ({ id: b.id + '~keys', prompt: b.prompt, durationMs: b.durationMs, keys: b.keys }), anatomy: false },
    { name: '-lively(compile)', clip: (d) => compileRun(d, { noLively: true }) },
    { name: '-personality(compile)', clip: (d) => compileRun(d, { noPersonality: true }) },
    { name: '-segments', clip: (d) => compileRun(d, { noSegments: true }) },
    { name: '-timeline', clip: (d) => compileRun(d, { noTimeline: true }) },
    { name: '-dance', clip: (d) => compileRun(d, { noDance: true }) },
  ];
  const all: Record<string, Record<string, Record<string, JitterCell>>> = {};
  const md: string[] = [];
  for (const { decision, name } of files.flatMap(loadRuns)) {
    const base = compileRun(decision);
    const res: Record<string, Record<string, JitterCell>> = {};
    for (const v of variants) {
      const c = v.clip(decision, base);
      const s = jitterSummary(jitterStats(c, { fps: FPS, sampler: (t) => sampleClip(c, t, v.anatomy === false ? { anatomy: false } : undefined) }));
      res[v.name] = s;
    }
    all[name] = res;
    md.push(`## ${name} (${base.keys.length} keys, ${(base.durationMs / 1000).toFixed(1)} s${decision.timeline ? ', timeline' : ''})`, '');
    md.push(`| variant | hfFrac all | hfRms all | rev/s all | jerkP95 all | jumpP99 all | hfFrac wrists | hfFrac head | hfRms hands m/s | rev/s hands | hfRms root |`, '|---|---|---|---|---|---|---|---|---|---|---|');
    for (const v of variants) {
      const s = res[v.name];
      md.push(`| ${v.name} | ${f(s.all.hfFrac)} | ${f(s.all.hfRms, 1)} | ${f(s.all.revPerS, 2)} | ${f(s.all.jerkP95, 0)} | ${f(s.all.jumpP99, 1)} | ${f(s.wrists.hfFrac)} | ${f(s.head.hfFrac)} | ${f(s.hands.hfRms)} | ${f(s.hands.revPerS, 2)} | ${f(s.root.hfRms)} |`);
    }
    md.push('');
  }
  const ref = realRef();
  if (ref) md.push(`mocap median: hfFrac ${f(ref.all.hfFrac)}, hfRms ${f(ref.all.hfRms, 1)}, rev/s ${f(ref.all.revPerS, 2)}, jerkP95 ${f(ref.all.jerkP95, 0)}, jumpP99 ${f(ref.all.jumpP99, 1)}, wrists hfFrac ${f(ref.wrists.hfFrac)}, head ${f(ref.head.hfFrac)}, hands hfRms ${f(ref.hands.hfRms)}, rev/s ${f(ref.hands.revPerS, 2)}, root hfRms ${f(ref.root.hfRms)}`);
  console.log(md.join('\n'));
  if (val('--json')) writeFileSync(val('--json')!, JSON.stringify(all, null, 1));
} else if (cmd === 'compare') {
  // compare two `clips --json` outputs (before, after) against the mocap medians (all takes for acting, dance takes)
  const [fa, fb] = argv.slice(1, 3);
  const A = JSON.parse(readFileSync(fa, 'utf8')) as { name: string; s: Record<string, JitterCell> }[];
  const B = new Map((JSON.parse(readFileSync(fb, 'utf8')) as { name: string; s: Record<string, JitterCell> }[]).map((r) => [r.name, r.s]));
  const real = JSON.parse(readFileSync(`${OUT}/real.json`, 'utf8')) as Record<string, { dance: boolean; s: Record<string, JitterCell> }>;
  const ref = (dance: boolean, k: string, m: keyof JitterCell) => median(Object.values(real).filter((x) => !dance || x.dance).map((x) => x.s[k][m]));
  const cols: [string, keyof JitterCell, number][] = [['all', 'hfFrac', 3], ['all', 'revPerS', 2], ['all', 'jumpP99', 0], ['head', 'hfFrac', 3], ['wrists', 'hfFrac', 3], ['hands', 'hfFrac', 3], ['hands', 'revPerS', 2], ['headPos', 'hfFrac', 3], ['root', 'hfFrac', 3], ['feet', 'hfFrac', 3]];
  const md = [`| clip | pops/s 60fps | big pops/s | ${cols.map(([k, m]) => `${k} ${m}`).join(' | ')} |`, `|---|---|---|${cols.map(() => '---').join('|')}|`];
  const PA = new Map(A.map((r) => [r.name, r as unknown as { pops60?: number; bigPops60?: number }]));
  const PB = new Map((JSON.parse(readFileSync(fb, 'utf8')) as { name: string; pops60?: number; bigPops60?: number }[]).map((r) => [r.name, r]));
  const pg: Record<string, { a: number[]; b: number[]; ba: number[]; bb: number[] }> = { acting: { a: [], b: [], ba: [], bb: [] }, dance: { a: [], b: [], ba: [], bb: [] } };
  const groups: Record<string, { a: number[][]; b: number[][] }> = { acting: { a: [], b: [] }, dance: { a: [], b: [] } };
  for (const r of A) {
    if (r.name.startsWith('**')) continue;
    const b = B.get(r.name);
    if (!b) continue;
    const dance = /gangnam|ymca|macarena|floss|chicken|twist|dance/i.test(r.name);
    const g = groups[dance ? 'dance' : 'acting'];
    g.a.push(cols.map(([k, m]) => r.s[k][m]));
    g.b.push(cols.map(([k, m]) => b[k][m]));
    const pa = PA.get(r.name), pb = PB.get(r.name);
    const pgg = pg[dance ? 'dance' : 'acting'];
    pgg.a.push(pa?.pops60 ?? NaN); pgg.b.push(pb?.pops60 ?? NaN); pgg.ba.push(pa?.bigPops60 ?? NaN); pgg.bb.push(pb?.bigPops60 ?? NaN);
    md.push(`| ${r.name.slice(0, 44)} | ${f(pa?.pops60 ?? NaN, 1)} → ${f(pb?.pops60 ?? NaN, 1)} | ${f(pa?.bigPops60 ?? NaN, 1)} → ${f(pb?.bigPops60 ?? NaN, 1)} | ${cols.map(([k, m, d]) => `${f(r.s[k][m], d)} → ${f(b[k][m], d)}`).join(' | ')} |`);
  }
  for (const [name, g] of Object.entries(groups)) {
    if (!g.a.length) continue;
    const dance = name === 'dance';
    const q2 = pg[name];
    const mean = (xs: number[]) => xs.filter(Number.isFinite).reduce((x, y) => x + y, 0) / Math.max(1, xs.filter(Number.isFinite).length);
    md.push(`| **${name} median (${g.a.length})** | ${f(mean(q2.a), 1)} → **${f(mean(q2.b), 1)}** (mean) | ${f(mean(q2.ba), 1)} → **${f(mean(q2.bb), 1)}** | ${cols.map(([k, m, d], c) => `${f(median(g.a.map((x) => x[c])), d)} → **${f(median(g.b.map((x) => x[c])), d)}** (mocap${dance ? ' dance' : ''} ${f(ref(dance, k, m), d)})`).join(' | ')} |`);
  }
  console.log(md.join('\n'));
} else if (cmd === 'pops') {
  // cumulative layer build-up at the render rate (60 fps): a pop is attributed to the first stage where it appears
  const fps = Number(val('--fps') ?? 60);
  const L = (b: CompiledClip, keep: (keyof LaggedClip)[]): HumanoidClip => {
    const c: LaggedClip = { id: b.id, prompt: b.prompt, durationMs: b.durationMs, keys: b.keys };
    for (const k of keep) if (b[k] !== undefined) (c as unknown as Record<string, unknown>)[k] = b[k];
    return c;
  };
  const stages: [string, (keyof LaggedClip)[], boolean][] = [
    ['keys', [], false], ['+lag', ['lagMs'], false], ['+style', ['lagMs', 'style'], false], ['+lively', ['lagMs', 'style', 'lively'], false],
    ['+idle', ['lagMs', 'style', 'lively', 'idle'], false], ['+real', ['lagMs', 'style', 'lively', 'idle', 'real'], false],
    ['+secondary', ['lagMs', 'style', 'lively', 'idle', 'real', 'secondary'], false], ['+anatomy', ['lagMs', 'style', 'lively', 'idle', 'real', 'secondary'], true],
  ];
  const tot: Record<string, number> = {};
  const md = [`| clip | s | ${stages.map((s) => s[0]).join(' | ')} | worst new pops |`, `|---|---|${stages.map(() => '---').join('|')}|---|`];
  for (const { decision, name } of files.flatMap(loadRuns)) {
    const base = compileRun(decision);
    let prev: ReturnType<typeof findPops> = [];
    const cells: number[] = [];
    const worst: string[] = [];
    for (const [sn, keep, anat] of stages) {
      const c = L(base, keep);
      const fr = sampleFrames(c, fps, (t) => sampleClip(c, t, anat ? undefined : { anatomy: false })).s;
      const pops = findPops(fr, fps);
      const fresh = pops.filter((p) => !prev.some((q) => q.joint === p.joint && Math.abs(q.frame - p.frame) <= 2));
      cells.push(fresh.length);
      tot[sn] = (tot[sn] ?? 0) + fresh.length;
      for (const p of fresh.sort((a, b) => b.jump - a.jump).slice(0, 2)) worst.push(`${sn} ${p.joint}@${Math.round(p.tMs)} ${p.jump}`);
      prev = pops;
    }
    md.push(`| ${name} | ${(base.durationMs / 1000).toFixed(1)} | ${cells.join(' | ')} | ${worst.slice(0, 6).join('; ')} |`);
  }
  md.push(`| **total** | | ${stages.map((s) => tot[s[0]] ?? 0).join(' | ')} | |`);
  console.log(md.join('\n'));
} else {
  console.error('usage: jitter-eval.ts real | clips <run.json...> | attrib <run.json...>');
  process.exit(2);
}
export type { JitterStats };
