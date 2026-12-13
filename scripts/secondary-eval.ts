// Secondary-motion layer evaluation (docs/secondary.md): the layer off vs each preset on FIXED decisions.
//
//   npx tsx scripts/secondary-eval.ts record [--only gangnam,ymca] [--fresh]
//       dance prompts through HumanoidService.run with the dashboard defaults (gangnam x 8 seeds, the other dance cards
//       x 2) -> out/secondary/runs.json. eval20 uses the recorded defaults decisions (data/quality/decisions-defaults-final.json).
//   npx tsx scripts/secondary-eval.ts judge [--presets 'subtle;natural;dancer;dancer:lag=0'] [--report name] [--sets dance,eval20] [--no-astra] [--no-video]
//       per clip x preset: Tier 1 (hard fails, anatomically_impossible), puppet stats, combined judge; per preset vs
//       off: astra pairwise on rendered evidence boards (both orders) -> out/secondary/report.md|json
//   npx tsx scripts/secondary-eval.ts puppet-real
//       puppet stats of the real mocap takes (all, and the dance takes) -> out/secondary/puppet-real.json
//
// Paid results are cached in out/secondary/judge-cache.json (clip id) and pair-cache.json.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import { compileClipDetailed, type CompiledClip } from '../src/humanoid/compile.js';
import { registerCustomPose } from '../src/humanoid/poses.js';
import { sampleTrace } from '../src/humanoid/sample.js';
import { HUMANOID_HARD_CHECKS, judgeHumanoid, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/index.js';
import { planAnchor } from '../src/humanoid/anchor/types.js';
import { puppetStats, type PuppetStats } from '../src/humanoid/secondary/puppet.js';
import { trackToClip } from '../src/humanoid/realism/v2.js';
import type { SecondaryPreset, SecondarySetting } from '../src/humanoid/secondary/params.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const cmd = argv[0];
const val = (f: string) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const has = (f: string) => argv.includes(f);
const OUT = 'out/secondary';
mkdirSync(OUT, { recursive: true });
const hash = (x: unknown) => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 20);

const DANCES: { id: string; prompt: string; seeds: number[] }[] = [
  { id: 'gangnam', prompt: 'do the gangnam style', seeds: [101, 102, 103, 104, 105, 106, 107, 108] },
  { id: 'ymca', prompt: 'do the YMCA dance', seeds: [201, 202] },
  { id: 'macarena', prompt: 'do the macarena', seeds: [301, 302] },
  { id: 'floss', prompt: 'do the floss dance', seeds: [401, 402] },
  { id: 'chicken', prompt: 'do the chicken dance', seeds: [501, 502] },
  { id: 'twist', prompt: 'do the twist', seeds: [601, 602] },
];
/** The dashboard's request defaults (docs/defaults.md: real motion auto, timeline auto, self-correct light). */
const UI_DEFAULTS = { realMotion: 'auto', timeline: 'auto', selfCorrect: { rounds: 2, allowReference: false, allowScript: false } };

interface Run { key: string; set: 'dance' | 'eval20'; move: string; prompt: string; decision: SequenceDecision; ms?: number; costUsd?: number }
const RUNS = `${OUT}/runs.json`;
const loadRuns = (): Record<string, Run> => (existsSync(RUNS) ? JSON.parse(readFileSync(RUNS, 'utf8')).entries : {});

async function pool<T>(xs: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < xs.length) await fn(xs[i++]); }));
}

async function record() {
  const only = val('--only')?.split(',');
  const runs = loadRuns();
  const { HumanoidService } = await import('../src/server/humanoid.js');
  const jobs = DANCES.filter((m) => !only || only.includes(m.id)).flatMap((m) => m.seeds.map((seed) => ({ m, seed, key: `dance/${m.id}_s${seed}` }))).filter((j) => has('--fresh') || !runs[j.key]);
  console.log(`[secondary] ${jobs.length} runs`);
  let cost = 0;
  await pool(jobs, 4, async ({ m, seed, key }) => {
    const dir = mkdtempSync(join(tmpdir(), 'secondary-eval-'));
    const svc = new HumanoidService({ statePath: join(dir, 'state.json'), benchPath: join(dir, 'bench.json'), offlineJudge: true, log: (x) => { if (/failed|error/i.test(x)) console.log(`  [svc ${key}] ${x}`); } });
    const t0 = performance.now();
    try {
      const run = await svc.run({ prompt: m.prompt, mode: 'decisions', system2: true, planner: 'script', scriptMode: 'fast', seed, ...UI_DEFAULTS } as never);
      const d = run.decision;
      const c = (d.costUsd ?? 0) + (d.plan.costUsd ?? 0) + ((run as { selfCorrect?: { costUsd?: number } }).selfCorrect?.costUsd ?? 0);
      cost += c;
      runs[key] = { key, set: 'dance', move: m.id, prompt: m.prompt, decision: d, ms: Math.round(performance.now() - t0), costUsd: c };
      console.log(`  ${key} ${runs[key].ms} ms $${c.toFixed(4)} ${d.beats.length} beats${planAnchor(d.plan) ? ' anchored' : ''}`);
    } catch (e) {
      console.log(`  ${key} FAILED ${(e as Error).message}`);
    }
    writeFileSync(RUNS, JSON.stringify({ version: 1, at: new Date().toISOString(), entries: runs }) + '\n');
  });
  console.log(`[secondary] cost $${cost.toFixed(3)}`);
}

function eval20(): Run[] {
  const e = JSON.parse(readFileSync('data/quality/decisions-defaults-final.json', 'utf8')).entries as Record<string, { prompt: string; decision: SequenceDecision }>;
  return Object.entries(e).map(([id, x]) => ({ key: `eval20/${id}`, set: 'eval20', move: id, prompt: x.prompt, decision: x.decision }));
}

/** A preset, or a preset with overrides written `dancer:lag=0,armMomentum=0.5` (experiments). */
export function settingOf(v: string): SecondarySetting {
  const [preset, over] = v.split(':');
  if (!over) return preset as SecondaryPreset;
  return { preset: preset as SecondaryPreset, ...Object.fromEntries(over.split(',').map((kv) => { const [k, x] = kv.split('='); return [k, Number(x)]; })) };
}
export function compileWith(d: SequenceDecision, preset: string): CompiledClip {
  for (const b of d.beats) for (const cp of b.customPoses ?? []) registerCustomPose(cp);
  const s = settingOf(preset);
  return compileClipDetailed(d, preset === 'off' ? { noSecondary: true } : { secondary: { acting: s, dance: s } }).clip;
}

/** The dance window of a clip (its first grid), or the whole clip. */
const window = (c: CompiledClip): [number, number] => { const g = c.dance?.[0]; return g ? [g.t0Ms, g.t0Ms + g.counts * g.countMs] : [0, c.durationMs]; };

interface ClipRow { key: string; set: string; move: string; preset: string; id: string; hard: string[]; impossible: boolean; puppet: PuppetStats; combined?: number; motion?: number; intent?: number; realismLogit?: number }

async function judge() {
  const presets = ['off', ...(val('--presets') ?? 'subtle;natural;dancer').split(';')];
  const sets = (val('--sets') ?? 'dance,eval20').split(',');
  const runs = [...(sets.includes('dance') ? Object.values(loadRuns()) : []), ...(sets.includes('eval20') ? eval20() : [])];
  const jc: Record<string, { combined: number; motion?: number; intent?: number; realismLogit?: number }> = existsSync(`${OUT}/judge-cache.json`) ? JSON.parse(readFileSync(`${OUT}/judge-cache.json`, 'utf8')) : {};
  const pc: Record<string, { verdicts: Record<string, string>; costUsd: number }> = existsSync(`${OUT}/pair-cache.json`) ? JSON.parse(readFileSync(`${OUT}/pair-cache.json`, 'utf8')) : {};
  const save = () => { writeFileSync(`${OUT}/judge-cache.json`, JSON.stringify(jc)); writeFileSync(`${OUT}/pair-cache.json`, JSON.stringify(pc)); };
  const rows: ClipRow[] = [];
  const clips = new Map<string, { clip: CompiledClip; run: Run }>();
  // 1. compile + free metrics
  for (const r of runs) for (const p of presets) {
    const clip = compileWith(r.decision, p);
    clips.set(`${r.key}/${p}`, { clip, run: r });
    const checks = runHumanoidChecks(clip, sampleTrace(clip, recommendedSampleCount(clip)), r.decision);
    const hard = checks.filter((c) => !c.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(c.name)).map((c) => c.name);
    const [t0, t1] = window(clip);
    rows.push({ key: r.key, set: r.set, move: r.move, preset: p, id: clip.id, hard, impossible: hard.includes('anatomically_impossible'), puppet: puppetStats(clip, t0, t1) });
  }
  console.log(`[secondary] compiled ${rows.length} clips`);
  // 2. renders + combined judge + astra
  if (!has('--no-video')) {
    const { createCapturer } = await import('../src/humanoid/capture.js');
    const { evidenceBoard } = await import('../src/humanoid/videojudge/evidence.js');
    const { videoPairOnce, combineOrders, PAIR_KEYS } = await import('../src/humanoid/videojudge/judge.js');
    mkdirSync(`${OUT}/boards`, { recursive: true });
    mkdirSync(`${OUT}/sheets`, { recursive: true });
    const cap = await createCapturer();
    const rend = new Map<string, { sheet: Buffer; board: Buffer }>();
    try {
      for (const [k, { clip }] of clips) {
        const sp = `${OUT}/sheets/${clip.id}.png`, bp = `${OUT}/boards/${clip.id}.png`;
        const sheet = existsSync(sp) ? readFileSync(sp) : await cap.contactSheet(clip, { title: false });
        if (!existsSync(sp)) writeFileSync(sp, sheet);
        const board = existsSync(bp) ? readFileSync(bp) : (await evidenceBoard(clip, sampleTrace(clip, Math.max(48, recommendedSampleCount(clip))), { capturer: cap })).png;
        if (!existsSync(bp)) writeFileSync(bp, board);
        rend.set(k, { sheet, board });
      }
    } finally {
      await cap.close();
    }
    console.log(`[secondary] rendered ${rend.size}`);
    await pool([...clips.entries()], 6, async ([k, { clip, run }]) => {
      if (jc[clip.id]) return;
      const anchor = planAnchor(run.decision.plan);
      try {
        const d = await judgeHumanoid({ clip, trace: sampleTrace(clip, recommendedSampleCount(clip)), decision: run.decision, sheetPng: rend.get(k)!.sheet, ...(anchor ? { moveCard: anchor.card } : {}) }, { tier2: true, tier3: false, video: true, rewardMode: 'combined' });
        jc[clip.id] = { combined: d.combined.score, ...(d.combined.motion !== undefined ? { motion: d.combined.motion } : {}), ...(d.combined.intent !== undefined ? { intent: d.combined.intent } : {}), ...(d.realismV2 ? { realismLogit: d.realismV2.logit } : {}) };
        save();
      } catch (e) { console.log(`  judge ${k}: ${(e as Error).message}`); }
    });
    if (!has('--no-astra')) {
      const jobs = runs.flatMap((r) => presets.filter((p) => p !== 'off').map((p) => ({ r, p })));
      await pool(jobs, 6, async ({ r, p }) => {
        const A = clips.get(`${r.key}/${p}`)!, B = clips.get(`${r.key}/off`)!;
        if (A.clip.id === B.clip.id) return;
        const k = `astra:${hash([A.clip.id, B.clip.id, r.prompt])}`;
        if (pc[k]) return;
        try {
          const a = rend.get(`${r.key}/${p}`)!.board, b = rend.get(`${r.key}/off`)!.board;
          const [ab, ba] = await Promise.all([videoPairOnce(r.prompt, a, b, { model: 'gpt-6.3-astra' }), videoPairOnce(r.prompt, b, a, { model: 'gpt-6.3-astra' })]);
          pc[k] = { verdicts: combineOrders(ab.json, ba.json, PAIR_KEYS), costUsd: ab.costUsd + ba.costUsd };
          save();
        } catch (e) { console.log(`  astra ${r.key} ${p}: ${(e as Error).message}`); }
      });
    }
    for (const row of rows) Object.assign(row, jc[row.id] ?? {});
  }
  // 3. report
  const groups: [string, (r: ClipRow) => boolean][] = [['gangnam', (r) => r.move === 'gangnam'], ['other dances', (r) => r.set === 'dance' && r.move !== 'gangnam'], ['eval20', (r) => r.set === 'eval20']];
  const mean = (xs: (number | undefined)[]) => { const f = xs.filter((x): x is number => x !== undefined && Number.isFinite(x)); return f.length ? f.reduce((s, x) => s + x, 0) / f.length : NaN; };
  const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(3) : '–');
  const md: string[] = ['# Secondary motion: layer off vs presets', '', `Generated ${new Date().toISOString()} by \`npx tsx scripts/secondary-eval.ts judge\`. Fixed decisions; each preset applied to acting and dance. Combined = the default reward (docs/judges.md). Astra = gpt-6.3-astra pairwise on rendered evidence boards, both orders, disagreement = tie; cells preset wins - off wins (ties).`, ''];
  for (const [g, sel] of groups) {
    const gr = rows.filter(sel);
    if (!gr.length) continue;
    md.push(`## ${g} (n=${new Set(gr.map((r) => r.key)).size})`, '', '| preset | combined | combined motion | realism v2 logit | combined vs off (W-L-T, >0.01) | astra overall | astra natural | astra prompt | hard-fail clips | anatomically_impossible | linkCorr | vertCorr | followLag ms | headStab | distalRatio |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
    for (const p of presets) {
      const xs = gr.filter((r) => r.preset === p);
      const wlt = [0, 0, 0], as = { overall: [0, 0, 0], natural: [0, 0, 0], matches_prompt: [0, 0, 0] } as Record<string, number[]>;
      for (const x of xs) {
        const off = gr.find((r) => r.key === x.key && r.preset === 'off')!;
        if (p !== 'off' && x.combined !== undefined && off.combined !== undefined) { const dlt = x.combined - off.combined; wlt[dlt > 0.01 ? 0 : dlt < -0.01 ? 1 : 2]++; }
        const run = runs.find((r) => r.key === x.key)!;
        const v = p === 'off' ? undefined : pc[`astra:${hash([x.id, off.id, run.prompt])}`]?.verdicts;
        if (v) for (const q of Object.keys(as)) as[q][v[q] === 'a' ? 0 : v[q] === 'b' ? 1 : 2]++;
      }
      const cell = (a: number[]) => (p === 'off' ? '–' : `${a[0]}-${a[1]} (${a[2]})`);
      md.push(`| ${p} | ${f2(mean(xs.map((x) => x.combined)))} | ${f2(mean(xs.map((x) => x.motion)))} | ${f2(mean(xs.map((x) => x.realismLogit)))} | ${cell(wlt)} | ${cell(as.overall)} | ${cell(as.natural)} | ${cell(as.matches_prompt)} | ${xs.filter((x) => x.hard.length).length} | ${xs.filter((x) => x.impossible).length} | ${f2(mean(xs.map((x) => x.puppet.linkCorr)))} | ${f2(mean(xs.map((x) => x.puppet.vertCorr)))} | ${mean(xs.map((x) => x.puppet.followLagMs)).toFixed(1)} | ${f2(mean(xs.map((x) => x.puppet.headStab)))} | ${f2(mean(xs.map((x) => x.puppet.distalRatio)))} |`);
    }
    md.push('');
  }
  if (existsSync(`${OUT}/puppet-real.json`)) {
    const pr = JSON.parse(readFileSync(`${OUT}/puppet-real.json`, 'utf8')) as Record<string, PuppetStats & { dance: boolean }>;
    const v = Object.values(pr);
    md.push('## real mocap (puppet stats)', '', '| set | n | linkCorr | vertCorr | followLag ms | headStab | distalRatio |', '|---|---|---|---|---|---|---|');
    for (const [name, xs] of [['all takes', v], ['dance takes', v.filter((x) => x.dance)]] as const) md.push(`| ${name} | ${xs.length} | ${f2(mean(xs.map((x) => x.linkCorr)))} | ${f2(mean(xs.map((x) => x.vertCorr)))} | ${mean(xs.map((x) => x.followLagMs)).toFixed(1)} | ${f2(mean(xs.map((x) => x.headStab)))} | ${f2(mean(xs.map((x) => x.distalRatio)))} |`);
    md.push('');
  }
  md.push('<details><summary>per clip</summary>', '', '| clip | preset | combined | hard | linkCorr | vertCorr | headStab |', '|---|---|---|---|---|---|---|');
  for (const r of rows) md.push(`| ${r.key} | ${r.preset} | ${f2(r.combined ?? NaN)} | ${r.hard.join(', ')} | ${f2(r.puppet.linkCorr)} | ${f2(r.puppet.vertCorr)} | ${f2(r.puppet.headStab)} |`);
  md.push('', '</details>');
  const name = val('--report') ?? 'report';
  writeFileSync(`${OUT}/${name}.md`, md.join('\n') + '\n');
  writeFileSync(`${OUT}/${name}.json`, JSON.stringify(rows, null, 1));
  console.log(md.slice(0, md.indexOf('<details><summary>per clip</summary>')).join('\n'));
}

function puppetReal() {
  const idx = JSON.parse(readFileSync('data/motionlib/index.json', 'utf8')) as { clips: { id: string; label: string }[] };
  const tracks = JSON.parse(gunzipSync(readFileSync('data/motionlib/tracks.json.gz')).toString()) as Record<string, Parameters<typeof trackToClip>[0]>;
  const out: Record<string, PuppetStats & { dance: boolean }> = {};
  for (const c of idx.clips) {
    const t = tracks[c.id];
    if (!t) continue;
    const clip: HumanoidClip = { ...trackToClip(t), recorded: true };
    out[c.id] = { ...puppetStats(clip), dance: /danc/i.test(c.id + c.label) };
  }
  writeFileSync(`${OUT}/puppet-real.json`, JSON.stringify(out, null, 1));
  console.log(`[secondary] puppet stats for ${Object.keys(out).length} real takes`);
}

const main = cmd === 'record' ? record : cmd === 'judge' ? judge : cmd === 'puppet-real' ? async () => puppetReal() : undefined;
if (!main) { console.error('usage: secondary-eval.ts record|judge|puppet-real'); process.exit(1); }
main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
