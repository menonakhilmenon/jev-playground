// Video-guided motion through the text pipeline's realism layers (docs/video-guided.md "Realism layers").
//
//   npx tsx scripts/videoguide-layers.ts gt [--yes] [--reps 1,2,3]      # CMU ground truth: A, A+L, Bhd, Bhd+L, ablations
//   npx tsx scripts/videoguide-layers.ts run [--yes] [--reps 1,2,3]     # public videos: A+L, Bhd+L, ablation clips
//   npx tsx scripts/videoguide-layers.ts judge --yes [--reps 1,2,3]     # free judges + matches-video + astra pairs
//   npx tsx scripts/videoguide-layers.ts report                         # -> out/video-guided/layers/report.md
//   npx tsx scripts/videoguide-layers.ts strips [--rep 1]               # video | A | A+L | Bhd+L | D | E, front + side
//
// Inputs come from scripts/videoguide-e2e.ts (frames, dets, the A / D / E / Bhd clips) and scripts/videoguide-gt.ts
// (renders, dets). Decision-model readings are cached in out/video-guided/cache (only new key frames are paid).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { HumanoidClip } from '../src/humanoid/types.js';
import { sampleTrace } from '../src/humanoid/sample.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/index.js';
import { judgeRealism } from '../src/humanoid/realism/index.js';
import { judgeRealismV2 } from '../src/humanoid/realism/v2.js';
import { BONE_GROUPS } from '../src/humanoid/imagekeys/accuracy.js';
import { readKeyFrames, variantA, variantAL, variantBClip, variantBL, videoMotion, type Spend, type VideoInput } from '../src/humanoid/videoguide/pipeline.js';
import { parseLayers, VIDEO_LAYERS_DEFAULT, type VideoLayer } from '../src/humanoid/videoguide/layers.js';
import { OUT, bootCI, fmt, fmtCI, loadCache, mean, saveCache } from './videoguide-lib.js';
import * as GTS from './videoguide-gt.js';
import * as E2 from './videoguide-e2e.js';

const argv = process.argv.slice(2);
const cmd = argv[0];
const has = (f: string) => argv.includes(f);
const val = (f: string, d?: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
const LY = `${OUT}/layers`;
mkdirSync(LY, { recursive: true });
const reps = () => (val('--reps') ?? '1,2,3').split(',').map(Number);
const progress = (s: string) => writeFileSync(`${LY}/PROGRESS.txt`, `${new Date().toISOString().replace('T', ' ').slice(0, 19)} ${s}\n`, { flag: 'a' });

/** The +L set and its ablations: leave one layer out, and the two opt-in extras. */
const DEFAULT = [...VIDEO_LAYERS_DEFAULT] as VideoLayer[];
export const ABLATE: Record<string, VideoLayer[]> = {
  'A+L': DEFAULT,
  ...Object.fromEntries(DEFAULT.map((l) => [`A+L-${l}`, DEFAULT.filter((x) => x !== l)])),
  'A+L+secondary': [...DEFAULT, 'secondary'],
  'A+L+coupling': [...DEFAULT, 'coupling'],
  ...Object.fromEntries((['anatomy', 'ground', 'c1', 'idle', 'lively'] as VideoLayer[]).map((l) => [`A+${l}`, [l]])),
};

/** Head readings for `frames` (cached per sequence and rep; new frames are paid). */
async function headReadings(seq: string, v: VideoInput, frames: number[], rep: number, paid: boolean) {
  const cache = loadCache(seq);
  const rk = String(rep);
  const bins = (cache.bins[rk] ??= {});
  const spend = (cache.spend[rk] ??= []);
  const missing = [...new Set(frames)].filter((i) => !bins[i]);
  const fresh: Spend[] = [];
  if (missing.length && paid) {
    await readKeyFrames(v, missing, bins, fresh);
    spend.push(...fresh);
    saveCache(seq, cache);
  }
  const ok = [...new Set(frames)].every((i) => bins[i]);
  const cost = [...new Set(frames)].reduce((a, i) => a + (bins[i]?.costUsd ?? 0), 0);
  return { bins, ok, cost, newCost: fresh.reduce((a, s) => a + s.costUsd, 0) };
}

// ---------------- ground truth ----------------
async function gt() {
  const paid = has('--yes');
  const rows: Record<string, unknown>[] = [];
  let newCost = 0;
  for (const s of GTS.seqs()) {
    const g = GTS.loadTake(s.take.id);
    const v = GTS.inputOf(s);
    const times = v.dets.map((d) => d.tMs);
    const peaks = GTS.truePeaks(g, times);
    const motion = videoMotion(v);
    const A = variantA(v, motion);
    const L = variantAL(v, motion, DEFAULT);
    const kt = (keys: { index: number }[]) => [keys.map((k) => times[k.index] - times[0]), keys.map((k) => times[k.index])] as const;
    // sampled-clip peak timing: the clip's own speed minima vs the truth's (what layers can move)
    const clipPeaks = (c: HumanoidClip) => GTS.truePeaks(c, times.map((t) => t - times[0])).map((t) => t + times[0]);
    const near = (t: number, xs: number[]) => (xs.length ? Math.min(...xs.map((x) => Math.abs(x - t))) : NaN);
    const peakErr = (c: HumanoidClip) => { const cp = clipPeaks(c); return { recallMs: mean(peaks.map((p) => near(p, cp))), hit100: peaks.length ? peaks.filter((p) => near(p, cp) <= 100).length / peaks.length : NaN, n: cp.length }; };
    for (const rep of reps()) {
      const clips: Record<string, { clip: HumanoidClip; keys: { index: number }[] }> = { A: { clip: A.clip, keys: A.keys }, 'A+L': { clip: L.clip, keys: L.keys } };
      if (rep === reps()[0]) for (const [name, layers] of Object.entries(ABLATE)) if (name !== 'A+L') { const r = variantAL(v, motion, layers); clips[name] = { clip: r.clip, keys: r.keys }; }
      const hA = await headReadings(`gt_${s.seq}`, v, A.keys.map((k) => k.index), rep, paid);
      const hL = await headReadings(`gt_${s.seq}`, v, L.keys.map((k) => k.index), rep, paid);
      newCost += hA.newCost + hL.newCost;
      if (hA.ok) clips.Bhd = { clip: variantBClip(v, motion, A.keys, hA.bins, 'theory', undefined, ['head']), keys: A.keys };
      if (hL.ok) clips['Bhd+L'] = { clip: variantBL(v, L, hL.bins, DEFAULT), keys: L.keys };
      for (const [name, { clip, keys }] of Object.entries(clips)) {
        const [a, b] = kt(keys);
        const m = GTS.metricsFor(g, clip, times, [...a], [...b], peaks);
        rows.push({ seq: s.seq, rep, variant: name, durationMs: clip.durationMs, gtMs: times[times.length - 1], ...m, clipPeaks: peakErr(clip) });
      }
      const get = (n: string) => (rows.find((r) => r.seq === s.seq && r.rep === rep && r.variant === n) as { perFrame: Record<string, number> } | undefined)?.perFrame.mean;
      console.log(`  ${s.seq.padEnd(40)} r${rep} A ${fmt(get('A'))} A+L ${fmt(get('A+L'))} Bhd ${fmt(get('Bhd'))} Bhd+L ${fmt(get('Bhd+L'))}`);
    }
    progress(`gt ${s.seq} done`);
  }
  writeFileSync(`${LY}/gt-rows.json`, JSON.stringify(rows, null, 1));
  console.log(`[gt] ${rows.length} rows; new decision-model spend $${newCost.toFixed(4)}`);
  writeFileSync(`${LY}/gt-spend.json`, JSON.stringify({ newCost }));
}

// ---------------- public videos: clips ----------------
const clipPath = (name: string, variant: string, rep: number) => `${LY}/e2e/${name}/${variant}@${rep}.json`;
const metaPath = (name: string, variant: string, rep: number) => clipPath(name, variant, rep).replace(/\.json$/, '.meta.json');
/** A / D / E / Bhd come from the e2e run (the same clips the earlier report judged). */
const loadAny = (v: E2.VideoSpec, variant: string, rep: number): HumanoidClip | undefined => {
  if (['A', 'D', 'E', 'Bhd', 'B', 'C'].includes(variant)) return E2.loadClip(v, variant, rep);
  const p = clipPath(v.name, variant, rep);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : undefined;
};

async function run() {
  const paid = has('--yes');
  let newCost = 0;
  for (const v of E2.VIDEOS) {
    mkdirSync(`${LY}/e2e/${v.name}`, { recursive: true });
    const input = await E2.inputOf(v);
    const det = JSON.parse(readFileSync(`${E2.E2E}/${v.name}/detect-timing.json`, 'utf8')) as { msPerFrame: number; frames: number };
    const t0 = performance.now();
    const motion = videoMotion(input);
    const L = variantAL(input, motion, DEFAULT);
    const ms = performance.now() - t0;
    for (const rep of reps()) {
      const save = (name: string, clip: HumanoidClip, meta: Record<string, number>) => { writeFileSync(clipPath(v.name, name, rep), JSON.stringify(clip)); writeFileSync(metaPath(v.name, name, rep), JSON.stringify(meta)); };
      save('A+L', L.clip, { costUsd: 0, latencyMs: det.msPerFrame * det.frames + ms, keys: L.keys.length });
      for (const [name, layers] of Object.entries(ABLATE)) if (name !== 'A+L') save(name, variantAL(input, motion, layers).clip, { costUsd: 0, latencyMs: 0 });
      const h = await headReadings(`e2e_${v.name}`, input, L.keys.map((k) => k.index), rep, paid);
      newCost += h.newCost;
      if (h.ok) save('Bhd+L', variantBL(input, L, h.bins, DEFAULT), { costUsd: h.cost, latencyMs: det.msPerFrame * det.frames + ms, keys: L.keys.length });
      console.log(`[run] ${v.name} r${rep}: keys A+L ${L.keys.length}${h.ok ? ', Bhd+L ok' : ', Bhd+L missing readings (add --yes)'}`);
    }
    progress(`run ${v.name} done`);
  }
  console.log(`[run] new decision-model spend $${newCost.toFixed(4)}`);
  writeFileSync(`${LY}/run-spend.json`, JSON.stringify({ newCost }));
}

// ---------------- judges ----------------
const FREE_VARIANTS = ['A', 'D', 'E', 'Bhd', 'A+L', 'Bhd+L', ...Object.keys(ABLATE).filter((x) => x !== 'A+L')];
/** Paid pairs: [a, b, kinds]. */
const PAIRS: Array<[string, string, Array<'match' | 'astra'>]> = [
  ['A+L', 'A', ['match', 'astra']],
  ['A+L', 'D', ['match', 'astra']],
  ['Bhd+L', 'A+L', ['match', 'astra']],
  ['A+L', 'E', ['astra']],
  // the ground layer alone costs realism v1 on the free judges: does dropping the misread lift read better?
  ['A+L', 'A+L-ground', ['match', 'astra']],
];
const JC = `${LY}/judge-cache.json`;
const jc: Record<string, any> = existsSync(JC) ? JSON.parse(readFileSync(JC, 'utf8')) : {};
const saveJc = () => writeFileSync(JC, JSON.stringify(jc));

function freeJudge(v: E2.VideoSpec, name: string, rep: number, c: HumanoidClip) {
  const k = `free|${v.name}|${name}|${rep}|${c.id}`;
  if (jc[k]) return jc[k];
  const tr = sampleTrace(c, recommendedSampleCount(c));
  const t1 = runHumanoidChecks(c, tr);
  let v2: number | undefined;
  try { v2 = judgeRealismV2(c).score; } catch { v2 = undefined; }
  return (jc[k] = { tier1: t1.filter((x) => x.pass).length / t1.length, hardFails: t1.filter((x) => !x.pass && (HUMANOID_HARD_CHECKS as readonly string[]).includes(x.name)).length, fails: t1.filter((x) => !x.pass).map((x) => x.name), realism: judgeRealism(c).score, realismV2: v2, durationMs: c.durationMs });
}

async function judge() {
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const cap = await createCapturer();
  const paid = has('--yes');
  const { callVision } = await import('../src/judge/tier3.js');
  const { estimateCost } = await import('../src/judge/pricing.js');
  const { evidenceBoard } = await import('../src/humanoid/videojudge/evidence.js');
  const { videoPairOnce, combineOrders, PAIR_KEYS } = await import('../src/humanoid/videojudge/judge.js');
  const W = 150, H = 225;
  const jobs: Array<() => Promise<void>> = [];
  try {
    for (const v of E2.VIDEOS) {
      const input = await E2.inputOf(v);
      const ts = E2.stripTimes(input.dets.map((d) => d.tMs), 6);
      const vrow = await E2.videoRow(v, input, ts, W, H);
      for (const rep of reps()) {
        for (const name of FREE_VARIANTS) { const c = loadAny(v, name, rep); if (c) freeJudge(v, name, rep, c); }
        saveJc();
        if (!paid) continue;
        const rows = new Map<string, Buffer[]>();
        const boards = new Map<string, Buffer>();
        const rowOf = async (n: string, c: HumanoidClip) => rows.get(n) ?? (rows.set(n, await E2.renderRow(cap, c, ts, W, H)), rows.get(n)!);
        const boardOf = async (n: string, c: HumanoidClip) => {
          if (boards.has(n)) return boards.get(n)!;
          const bp = `${LY}/boards/${v.name}/${n}@${rep}-${c.id}.png`;
          if (!existsSync(bp)) { mkdirSync(`${LY}/boards/${v.name}`, { recursive: true }); writeFileSync(bp, (await evidenceBoard(c, sampleTrace(c, Math.max(48, recommendedSampleCount(c))), { capturer: cap })).png); }
          boards.set(n, readFileSync(bp));
          return boards.get(n)!;
        };
        for (const [a, b, kinds] of PAIRS) {
          const ca = loadAny(v, a, rep), cb = loadAny(v, b, rep);
          if (!ca || !cb) continue;
          if (kinds.includes('match')) {
            const mk = `match|${v.name}|${rep}|${ca.id}|${cb.id}`;
            if (!jc[mk]) {
              const ra = await rowOf(a, ca), rb = await rowOf(b, cb);
              jobs.push(async () => {
                const call = async (r1: Buffer[], r2: Buffer[]) => {
                  for (let att = 0; att < 4; att++) {
                    try {
                      const r = await callVision({ system: E2.MATCH_SYSTEM, text: `The person in the video: ${JSON.stringify(v.move)}. Compare mannequin rows 1 and 2 with the video row.`, images: [await E2.grid([['video', vrow], ['1', r1], ['2', r2]], W, H)], schemaName: 'video_match', schema: E2.MATCH_SCHEMA }, { model: 'gpt-6.3-astra', reasoningEffort: 'low', maxOutputTokens: 6000, timeoutMs: 180_000 });
                      return { json: r.json as Record<string, string>, costUsd: estimateCost('gpt-6.3-astra', r.inputTokens ?? 0, r.outputTokens ?? 0) };
                    } catch (e) { if (att === 3) throw e; await new Promise((res) => setTimeout(res, 3000 * (att + 1))); }
                  }
                  throw new Error('unreachable');
                };
                const [ab, ba] = await Promise.all([call(ra, rb), call(rb, ra)]);
                jc[mk] = { a, b, verdict: combineOrders(ab.json, ba.json, ['pose_match', 'timing_match', 'overall_match']), raw: [ab.json, ba.json], costUsd: ab.costUsd + ba.costUsd };
                saveJc();
              });
            }
          }
          if (kinds.includes('astra')) {
            const pk = `astra|${v.name}|${rep}|${ca.id}|${cb.id}`;
            if (!jc[pk]) {
              const A = await boardOf(a, ca), B = await boardOf(b, cb);
              jobs.push(async () => {
                const [ab, ba] = await Promise.all([videoPairOnce(v.move, A, B, { model: 'gpt-6.3-astra' }), videoPairOnce(v.move, B, A, { model: 'gpt-6.3-astra' })]);
                jc[pk] = { a, b, verdict: combineOrders(ab.json, ba.json, PAIR_KEYS), raw: [ab.json, ba.json], costUsd: ab.costUsd + ba.costUsd };
                saveJc();
              });
            }
          }
        }
      }
      progress(`judge prep ${v.name}`);
    }
    console.log(`[judge] ${jobs.length} paid pair jobs`);
    progress(`judge ${jobs.length} paid jobs queued`);
    let next = 0, done = 0;
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (next < jobs.length) {
        const job = jobs[next++];
        try { await job(); } catch (e) { console.log(`  job failed: ${(e as Error).message.slice(0, 200)}`); }
        if (++done % 10 === 0) { console.log(`  ${done}/${jobs.length}`); progress(`judge ${done}/${jobs.length}`); }
      }
    }));
  } finally {
    await cap.close();
  }
}

// ---------------- report ----------------
function report() {
  const L: string[] = ['# Video-guided motion through the realism layers', ''];
  const groups = ['mean', ...BONE_GROUPS];
  // GT
  if (existsSync(`${LY}/gt-rows.json`)) {
    const rows = JSON.parse(readFileSync(`${LY}/gt-rows.json`, 'utf8')) as Array<Record<string, any>>;
    const present = [...new Set(rows.map((r) => r.variant))];
    L.push(`## Ground truth (CMU renders, 14 sequences; A, A+L, Bhd, Bhd+L x ${reps().length} reps, ablations rep 1)`, '', `| variant | n | ${groups.join(' | ')} | 95% CI (mean) |`, `|---|---|${groups.map(() => '---').join('|')}|---|`);
    for (const v of present) { const rs = rows.filter((r) => r.variant === v); L.push(`| ${v} | ${rs.length} | ${groups.map((g) => fmt(mean(rs.map((r) => r.perFrame[g])))).join(' | ')} | ${fmtCI(bootCI(rs.map((r) => r.perFrame.mean)))} |`); }
    L.push('', '### Paired differences (per sequence x rep; negative = better)', '', `| pair | n | ${groups.join(' | ')} | CI (mean) |`, `|---|---|${groups.map(() => '---').join('|')}|---|`);
    const pair = (x: string, y: string) => {
      const ps = rows.filter((r) => r.variant === x).map((r) => [r, rows.find((a) => a.variant === y && a.seq === r.seq && a.rep === r.rep)]).filter(([, a]) => a) as Array<[any, any]>;
      if (ps.length) L.push(`| ${x} − ${y} | ${ps.length} | ${groups.map((g) => fmt(mean(ps.map(([r, a]) => r.perFrame[g] - a.perFrame[g])))).join(' | ')} | ${fmtCI(bootCI(ps.map(([r, a]) => r.perFrame.mean - a.perFrame.mean)))} |`);
    };
    pair('A+L', 'A'); pair('Bhd+L', 'A'); pair('Bhd+L', 'Bhd'); pair('Bhd+L', 'A+L');
    for (const v of present.filter((x) => x.startsWith('A+') && x !== 'A+L')) pair(v, v.startsWith('A+L') ? 'A+L' : 'A');
    L.push('', '### Timing', '', '| variant | peak→nearest key ms [CI] | peaks hit ≤100 ms (keys) | clip speed-minimum → truth peak ms [CI] | peaks hit ≤100 ms (clip) | keys / clip | dur / GT |', '|---|---|---|---|---|---|---|');
    for (const v of present) {
      const rs = rows.filter((r) => r.variant === v);
      L.push(`| ${v} | ${fmt(mean(rs.map((r) => r.timing.recallMs)), 0)} ${fmtCI(bootCI(rs.map((r) => r.timing.recallMs)), 0)} | ${fmt(mean(rs.map((r) => r.timing.hit100)) * 100, 0)}% | ${fmt(mean(rs.map((r) => r.clipPeaks.recallMs)), 0)} ${fmtCI(bootCI(rs.map((r) => r.clipPeaks.recallMs)), 0)} | ${fmt(mean(rs.map((r) => r.clipPeaks.hit100)) * 100, 0)}% | ${fmt(mean(rs.map((r) => r.timing.nKeys)), 1)} | ${fmt(mean(rs.map((r) => r.durationMs / r.gtMs)), 2)} |`);
    }
    L.push('');
  }
  // E2E free
  const vids = E2.VIDEOS;
  const R = reps();
  L.push(`## Public videos (8 clips x ${R.length} reps): free judges [95% CI]`, '', '| variant | n | realism v1 | realism v2 | Tier 1 pass | hard fails / clip | clips with a hard fail | $ / clip |', '|---|---|---|---|---|---|---|---|');
  const failCounts: Record<string, Record<string, number>> = {};
  for (const name of FREE_VARIANTS) {
    const fs = vids.flatMap((v) => R.map((r) => { const c = loadAny(v, name, r); return c ? { f: jc[`free|${v.name}|${name}|${r}|${c.id}`], m: existsSync(metaPath(v.name, name, r)) ? JSON.parse(readFileSync(metaPath(v.name, name, r), 'utf8')) : undefined } : undefined; })).filter((x) => x?.f) as Array<{ f: any; m: any }>;
    if (!fs.length) continue;
    for (const x of fs) for (const n of x.f.fails) ((failCounts[name] ??= {})[n] = (failCounts[name][n] ?? 0) + 1);
    const col = (g: (x: any) => number, d = 3) => `${fmt(mean(fs.map(g)), d)} ${fmtCI(bootCI(fs.map(g)), d)}`;
    L.push(`| ${name} | ${fs.length} | ${col((x) => x.f.realism)} | ${col((x) => x.f.realismV2 ?? NaN)} | ${col((x) => x.f.tier1, 2)} | ${fmt(mean(fs.map((x) => x.f.hardFails)), 2)} | ${fs.filter((x) => x.f.hardFails > 0).length}/${fs.length} | ${fmt(mean(fs.map((x) => x.m?.costUsd ?? 0)), 4)} |`);
  }
  L.push('', '### Tier 1 failures (clips failing each check)', '', '| variant | failures |', '|---|---|');
  for (const [n, c] of Object.entries(failCounts)) L.push(`| ${n} | ${Object.entries(c).sort((a, b) => b[1] - a[1]).map(([k, x]) => `${k} ${x}`).join(', ')} |`);
  // paired free diffs
  L.push('', '### Paired realism differences (per clip x rep)', '', '| pair | Δ realism v1 [CI] | Δ realism v2 [CI] | Δ hard fails |', '|---|---|---|---|');
  for (const [x, y] of [['A+L', 'A'], ['Bhd+L', 'Bhd'], ['Bhd+L', 'A+L'], ['A+L', 'E'], ['A+L', 'D'], ...Object.keys(ABLATE).filter((n) => n.startsWith('A+L') && n !== 'A+L').map((n) => [n, 'A+L']), ...Object.keys(ABLATE).filter((n) => !n.startsWith('A+L')).map((n) => [n, 'A'])]) {
    const ds = vids.flatMap((v) => R.map((r) => { const a = loadAny(v, x, r), b = loadAny(v, y, r); const fa = a && jc[`free|${v.name}|${x}|${r}|${a.id}`], fb = b && jc[`free|${v.name}|${y}|${r}|${b.id}`]; return fa && fb ? [fa.realism - fb.realism, (fa.realismV2 ?? NaN) - (fb.realismV2 ?? NaN), fa.hardFails - fb.hardFails] : undefined; })).filter(Boolean) as number[][];
    if (ds.length) L.push(`| ${x} − ${y} | ${fmt(mean(ds.map((d) => d[0])), 3)} ${fmtCI(bootCI(ds.map((d) => d[0])), 3)} | ${fmt(mean(ds.map((d) => d[1])), 3)} ${fmtCI(bootCI(ds.map((d) => d[1])), 3)} | ${fmt(mean(ds.map((d) => d[2])), 2)} |`);
  }
  // pairs
  for (const [kind, keys] of [['match', ['overall_match', 'pose_match', 'timing_match']], ['astra', ['natural', 'weight', 'timing', 'overall', 'matches_prompt']]] as const) {
    L.push('', `## ${kind === 'match' ? 'Matches the video (blind VLM, both orders; disagreement = tie): first-wins – second-wins (ties)' : 'Astra pairwise motion judge (evidence boards, both orders)'}`, '', `| pair | n | ${keys.join(' | ')} |`, `|---|---|${keys.map(() => '---').join('|')}|`);
    for (const [a, b, kinds] of PAIRS) {
      if (!kinds.includes(kind)) continue;
      const t = Object.fromEntries(keys.map((x) => [x, [0, 0, 0]])) as Record<string, number[]>;
      let n = 0;
      for (const v of vids) for (const r of R) {
        const ca = loadAny(v, a, r), cb = loadAny(v, b, r);
        const j = ca && cb && jc[`${kind}|${v.name}|${r}|${ca.id}|${cb.id}`];
        if (!j) continue;
        n++;
        for (const x of keys) t[x][j.verdict[x] === 'a' ? 0 : j.verdict[x] === 'b' ? 1 : 2]++;
      }
      if (n) L.push(`| ${a} vs ${b} | ${n} | ${keys.map((x) => `${t[x][0]}–${t[x][1]} (${t[x][2]})`).join(' | ')} |`);
    }
  }
  const paidRows = Object.entries(jc).filter(([k]) => k.startsWith('match|') || k.startsWith('astra|'));
  L.push('', `Judge spend: $${paidRows.reduce((a, [, r]) => a + (r.costUsd ?? 0), 0).toFixed(2)} (${paidRows.length} pair judgements, 2 calls each).`);
  for (const f of ['gt-spend.json', 'run-spend.json']) if (existsSync(`${LY}/${f}`)) L.push(`Decision-model readings, new in this pass (${f}): $${JSON.parse(readFileSync(`${LY}/${f}`, 'utf8')).newCost.toFixed(4)}.`);
  writeFileSync(`${LY}/report.md`, L.join('\n') + '\n');
  console.log(L.join('\n'));
}

// ---------------- strips ----------------
async function strips() {
  const rep = Number(val('--rep', '1'));
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const cap = await createCapturer();
  const W = 170, H = 255;
  try {
    mkdirSync(`${LY}/strips`, { recursive: true });
    for (const v of E2.VIDEOS) {
      const input = await E2.inputOf(v);
      const ts = E2.stripTimes(input.dets.map((d) => d.tMs), 8);
      const rows: Array<[string, Buffer[]]> = [['video', await E2.videoRow(v, input, ts, W, H)]];
      for (const name of ['A', 'A+L', 'Bhd+L', 'D', 'E']) {
        const c = loadAny(v, name, rep);
        if (!c) continue;
        rows.push([name, await E2.renderRow(cap, c, ts, W, H)]);
        if (name === 'A' || name === 'A+L') rows.push([`${name} side`, await cap.frames(c, ts.map((t) => Math.min(t, c.durationMs)), { view: 'side', width: W, height: H, follow: true })]);
      }
      writeFileSync(`${LY}/strips/${v.name}.png`, await E2.grid(rows, W, H));
      console.log(`[strips] ${LY}/strips/${v.name}.png`);
    }
  } finally {
    await cap.close();
  }
}

const main = { gt, run, judge, report: async () => report(), strips }[cmd as 'gt'];
if (!main) { console.log('usage: gt [--yes] | run [--yes] | judge [--yes] | report | strips'); process.exit(1); }
Promise.resolve().then(main).catch((e) => { console.error(e); process.exit(1); });
void parseLayers;
