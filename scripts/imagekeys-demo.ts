// Step 3 of the image-keys probe: end-to-end image-keyframe animation for prompts with real mocap counterparts,
// compared with the current pose-library pipeline (cached decisions in data/quality/decisions.json via compileClip)
// on Tier 1, the realism judge and the quality-scorecard metrics.
//
//   npx tsx scripts/imagekeys-demo.ts [--only bandai_bow_normal,...] [--prompt "free text"] [--rerun] [--yes]
//
// Paid runs (plan + K image edits + Decisions calls, ~$0.05 per prompt) print an estimate and need --yes; finished
// runs are cached in out/imagekeys/demo/<id>/run.json (+ PNGs) and re-scored for free.
// Outputs: out/imagekeys/demo/<id>/sheet.png (generated key images | extracted pose renders | final animation |
// library pipeline | real mocap), out/imagekeys/demo/report.md + report.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';
import type { HumanoidClip, SequenceDecision } from '../src/humanoid/types.js';
import { compileClip } from '../src/humanoid/compile.js';
import { sampleTrace } from '../src/humanoid/sample.js';
import { HUMANOID_HARD_CHECKS, recommendedSampleCount, runHumanoidChecks } from '../src/humanoid/judge/index.js';
import { judgeRealism } from '../src/humanoid/realism/index.js';
import { clipSeries } from '../src/humanoid/quality/series.js';
import { clipFeatures, comparePrompt, nearestDistances, poseDescriptors, type PhysicsSummary } from '../src/humanoid/quality/metrics.js';
import { promptScore } from '../src/humanoid/quality/scorecard.js';
import { createCapturer, type Capturer } from '../src/humanoid/capture.js';
import { createPoseLandmarker } from '../src/humanoid/imagekeys/mediapipe.js';
import { runImageKeys, type ImageKeysRun } from '../src/humanoid/imagekeys/pipeline.js';
import { assembleClip, type KeySpec } from '../src/humanoid/imagekeys/assemble.js';
import { guardBudget, spend, totalSpend, imageCount } from '../src/humanoid/imagekeys/ledger.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const has = (f: string) => argv.includes(f);
const val = (f: string, d?: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);

const DIR = 'out/imagekeys/demo';
const DEFAULT_IDS = ['bandai_bye_happy', 'bandai_bow_normal', 'cmu_113_23_stretch_yawn', 'cmu_143_18_sit_getup'];
const EST_PER_PROMPT = 0.06;

interface EvalItem { id: string; prompt: string }
const evalSet = JSON.parse(readFileSync('data/quality/eval-set.json', 'utf8')) as { items: EvalItem[] };
const decisions = JSON.parse(readFileSync('data/quality/decisions.json', 'utf8')) as { entries: Record<string, { decision: SequenceDecision }> };

/** Serializable run (PNG buffers saved as files). */
interface StoredRun {
  prompt: string;
  plan: ImageKeysRun['plan'];
  keys: Array<{ description: string; emotion: string; imageCostUsd: number; imageLatencyMs: number; extraction: { joints: KeySpec['joints']; latencyMs: number; costUsd: number; detail?: unknown }; decision: ImageKeysRun['keys'][number]['decision'] }>;
  cost: ImageKeysRun['cost'];
  latencyMs: ImageKeysRun['latencyMs'];
}

const denseTrace = (clip: HumanoidClip) => sampleTrace(clip, recommendedSampleCount(clip));
function physics(clip: HumanoidClip, decision?: SequenceDecision): PhysicsSummary & { results: { name: string; pass: boolean; detail: string }[] } {
  const res = runHumanoidChecks(clip, denseTrace(clip), decision);
  const fails = res.filter((c) => !c.pass).map((c) => c.name);
  return {
    passRate: res.filter((c) => c.pass).length / res.length,
    hardFails: fails.filter((n) => (HUMANOID_HARD_CHECKS as readonly string[]).includes(n)).length,
    fails,
    results: res.map((r) => ({ name: r.name, pass: r.pass, detail: r.detail })),
  };
}

async function strip(pngs: Buffer[], W: number, H: number, label: string): Promise<Buffer> {
  const comps = await Promise.all(pngs.map(async (p, i) => ({ input: await sharp(p).resize(W, H, { fit: 'contain', background: '#f4f1ec' }).toBuffer(), left: 150 + i * W, top: 0 })));
  const txt = `<svg xmlns="http://www.w3.org/2000/svg" width="150" height="${H}"><text x="8" y="${H / 2}" font-family="Helvetica" font-size="14" font-weight="600">${label}</text></svg>`;
  return sharp({ create: { width: 150 + Math.max(1, pngs.length) * W, height: H, channels: 3, background: '#f4f1ec' } }).composite([...comps, { input: Buffer.from(txt), left: 0, top: 0 }]).png().toBuffer();
}

async function sheet(cap: Capturer, id: string, keyImages: Buffer[], keyRenders: Buffer[], gen: HumanoidClip, lib: HumanoidClip | undefined, real: HumanoidClip | undefined): Promise<Buffer> {
  const W = 180, H = 270, N = 7;
  const times = (c: HumanoidClip) => Array.from({ length: N }, (_, i) => Math.round((c.durationMs * i) / (N - 1)));
  const rows = [
    await strip(keyImages, W, H, 'generated keys'),
    await strip(keyRenders, W, H, 'extracted poses'),
    await strip(await cap.frames(gen, times(gen), { view: 'front34', width: W, height: H }), W, H, 'image-keys clip'),
  ];
  if (lib) rows.push(await strip(await cap.frames(lib, times(lib), { view: 'front34', width: W, height: H }), W, H, 'library pipeline'));
  if (real) rows.push(await strip(await cap.frames(real, times(real), { view: 'front34', width: W, height: H }), W, H, 'real mocap'));
  const metas = await Promise.all(rows.map((r) => sharp(r).metadata()));
  const width = Math.max(...metas.map((m) => m.width!));
  let top = 30;
  const comps: { input: Buffer; left: number; top: number }[] = [];
  rows.forEach((r, i) => { comps.push({ input: r, left: 0, top }); top += metas[i].height! + 6; });
  const title = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="30"><text x="8" y="21" font-family="Helvetica" font-size="16" font-weight="600">${gen.prompt.replace(/&/g, '&amp;').replace(/</g, '&lt;')} (${id})</text></svg>`;
  comps.push({ input: Buffer.from(title), left: 0, top: 0 });
  return sharp({ create: { width, height: top, channels: 3, background: '#ffffff' } }).composite(comps).png().toBuffer();
}

async function main() {
  const custom = val('--prompt');
  const items: EvalItem[] = custom ? [{ id: 'custom_' + custom.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40), prompt: custom }] : (val('--only')?.split(',') ?? DEFAULT_IDS).map((id) => evalSet.items.find((i) => i.id === id)!).filter(Boolean);
  const todo = items.filter((it) => has('--rerun') || !existsSync(`${DIR}/${it.id}/run.json`));
  console.log(`[demo] ${items.length} prompts, ${todo.length} to run (~$${(todo.length * EST_PER_PROMPT).toFixed(2)}); spent so far $${totalSpend().toFixed(3)}, ${imageCount()} images`);
  if (todo.length && !has('--yes')) {
    console.log('  dry run: add --yes to spend (cached runs are scored below)');
  }
  const cap = await createCapturer();
  try {
    if (todo.length && has('--yes')) {
      guardBudget(todo.length * EST_PER_PROMPT);
      const mp = await createPoseLandmarker();
      try {
        for (const it of todo) {
          console.log(`[demo] ${it.id}: "${it.prompt}"`);
          const run = await runImageKeys(it.prompt, {
            mp, capturer: cap,
            onSpend: (kind, model, costUsd, latencyMs, note) => spend({ kind, model, costUsd, latencyMs, note }),
            log: (m) => console.log('   ' + m),
          });
          const d = `${DIR}/${it.id}`;
          mkdirSync(d, { recursive: true });
          run.keys.forEach((k, i) => {
            writeFileSync(`${d}/key${i}-image.png`, k.image);
            writeFileSync(`${d}/key${i}-render.png`, k.render);
            writeFileSync(`${d}/key${i}-input.png`, k.inputRender);
          });
          const stored: StoredRun = {
            prompt: run.prompt, plan: run.plan, cost: run.cost, latencyMs: run.latencyMs,
            keys: run.keys.map((k) => ({ description: k.plan.description, emotion: k.plan.emotion, imageCostUsd: k.imageCostUsd, imageLatencyMs: k.imageLatencyMs, extraction: { joints: k.extraction.joints, latencyMs: k.extraction.latencyMs, costUsd: k.extraction.costUsd, detail: k.extraction.detail }, decision: k.decision })),
          };
          writeFileSync(`${d}/run.json`, JSON.stringify(stored, null, 1));
          console.log(`   cost $${run.cost.total.toFixed(4)} (images $${run.cost.images.toFixed(4)}), wall ${(run.latencyMs.wall / 1000).toFixed(1)} s`);
        }
      } finally {
        await mp.close();
      }
    }

    // ---- score every cached run ----
    const catalog = JSON.parse(readFileSync('data/mocap/catalog.json', 'utf8')) as { id: string }[];
    const pool = catalog.flatMap((c) => poseDescriptors(clipSeries({ ...(JSON.parse(readFileSync(`out/mocap/clips/${c.id}.json`, 'utf8')) as HumanoidClip), recorded: true })));
    const report: Record<string, unknown>[] = [];
    for (const it of items) {
      const d = `${DIR}/${it.id}`;
      if (!existsSync(`${d}/run.json`)) continue;
      const run = JSON.parse(readFileSync(`${d}/run.json`, 'utf8')) as StoredRun;
      const specs: KeySpec[] = run.keys.map((k) => ({ description: k.description, joints: k.extraction.joints, tempo: k.decision.tempo, easing: k.decision.easing, hold: k.decision.hold, cycle: k.decision.cycle, changes: k.decision.changes }));
      const { clip: gen, held } = assembleClip(run.prompt, specs);
      writeFileSync(`${d}/clip.json`, JSON.stringify(gen));
      const realPath = `out/mocap/clips/${it.id}.json`;
      const real = existsSync(realPath) ? ({ ...(JSON.parse(readFileSync(realPath, 'utf8')) as HumanoidClip), prompt: it.prompt }) : undefined;
      const libDecision = decisions.entries[it.id]?.decision;
      const lib = libDecision ? compileClip(libDecision) : undefined;
      const score = (clip: HumanoidClip, decision?: SequenceDecision) => {
        const ph = physics(clip, decision);
        const rz = judgeRealism(clip);
        let sc: { headline: number; components: Record<string, number> } | undefined;
        let poseMean: number | undefined;
        if (real) {
          const m = comparePrompt(clipFeatures(clipSeries(clip)), clipFeatures(clipSeries(real)), { genNearest: nearestDistances(poseDescriptors(clipSeries(clip)), pool) }, { gen: ph, real: physics(real) });
          const s = promptScore(m);
          sc = { headline: s.headline, components: s.components as Record<string, number> };
          poseMean = m.pose.meanDeg;
        }
        return { durationMs: clip.durationMs, tier1PassRate: ph.passRate, tier1Fails: ph.fails, hardFails: ph.hardFails, realism: rz.score, realismLogit: rz.logit, realismFlags: Object.entries(rz.flags).filter(([, v]) => v).map(([k]) => k), scorecard: sc?.headline, components: sc?.components, poseNearestMeanDeg: poseMean };
      };
      const row = {
        id: it.id, prompt: it.prompt,
        keys: run.keys.map((k, i) => ({ description: k.description, tempo: k.decision.tempo, easing: k.decision.easing, hold: k.decision.hold, cycle: k.decision.cycle, held: held[i], changes: k.decision.changes })),
        cost: run.cost, latencyMs: run.latencyMs,
        imageKeys: score(gen),
        // the library clip is scored without its decision too (the image-keys clip has none), plus with it for reference
        library: lib ? score(lib) : undefined,
        libraryWithDecision: lib ? { tier1PassRate: physics(lib, libDecision).passRate } : undefined,
        real: real ? { durationMs: real.durationMs, realism: judgeRealism(real, undefined, { excludeSource: it.id }).score, tier1PassRate: physics(real).passRate } : undefined,
      };
      report.push(row);
      const keyImages = run.keys.map((_, i) => readFileSync(`${d}/key${i}-image.png`));
      const keyRenders = run.keys.map((_, i) => readFileSync(`${d}/key${i}-render.png`));
      writeFileSync(`${d}/sheet.png`, await sheet(cap, it.id, keyImages, keyRenders, gen, lib, real));
      const f = (x: number | undefined, n = 3) => (x === undefined ? '–' : x.toFixed(n));
      console.log(`[demo] ${it.id}: image-keys T1 ${f(row.imageKeys.tier1PassRate, 2)} realism ${f(row.imageKeys.realism)} score ${f(row.imageKeys.scorecard)} | library T1 ${f(row.library?.tier1PassRate, 2)} realism ${f(row.library?.realism)} score ${f(row.library?.scorecard)} | real realism ${f(row.real?.realism)}`);
    }
    writeFileSync(`${DIR}/report.json`, JSON.stringify(report, null, 1));
    const f = (x: unknown, n = 3) => (typeof x === 'number' ? x.toFixed(n) : '–');
    const md = [
      '# Image-keys end-to-end vs library pipeline', '',
      '| prompt | keys | IK Tier1 | lib Tier1 | IK realism | lib realism | real realism | IK scorecard | lib scorecard | IK pose dev (deg) | lib pose dev | IK dur ms | lib dur ms | real dur ms | $ / clip | wall s |',
      '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
      ...report.map((r: any) => `| ${r.prompt} | ${r.keys.length} | ${f(r.imageKeys.tier1PassRate, 2)} | ${f(r.library?.tier1PassRate, 2)} | ${f(r.imageKeys.realism)} | ${f(r.library?.realism)} | ${f(r.real?.realism)} | ${f(r.imageKeys.scorecard)} | ${f(r.library?.scorecard)} | ${f(r.imageKeys.poseNearestMeanDeg, 1)} | ${f(r.library?.poseNearestMeanDeg, 1)} | ${r.imageKeys.durationMs} | ${r.library?.durationMs ?? '–'} | ${r.real?.durationMs ?? '–'} | ${f(r.cost.total, 4)} | ${f(r.latencyMs.wall / 1000, 1)} |`),
      '',
      ...report.flatMap((r: any) => [`## ${r.prompt}`, '', ...r.keys.map((k: any, i: number) => `${i + 1}. ${k.description} — ${k.tempo}/${k.easing}/hold ${k.hold}/cycle ${k.cycle}; held parts: ${k.held.join(', ') || 'none'}`), '', `Tier 1 fails: image-keys [${r.imageKeys.tier1Fails.join(', ')}], library [${r.library?.tier1Fails.join(', ') ?? ''}]. Realism flags: image-keys [${r.imageKeys.realismFlags.join(', ')}], library [${r.library?.realismFlags.join(', ') ?? ''}].`, `Cost: plan $${f(r.cost.plan, 4)}, images $${f(r.cost.images, 4)}, extraction $${f(r.cost.extraction, 4)}, decisions $${f(r.cost.decisions, 4)}. Latency: plan ${f(r.latencyMs.plan / 1000, 1)} s, images ${f(r.latencyMs.images / 1000, 1)} s, extraction ${f(r.latencyMs.extraction / 1000, 1)} s, decisions ${f(r.latencyMs.decisions / 1000, 1)} s, wall ${f(r.latencyMs.wall / 1000, 1)} s.`, '']),
    ].join('\n');
    writeFileSync(`${DIR}/report.md`, md + '\n');
    console.log(`[demo] report -> ${DIR}/report.md; total spend $${totalSpend().toFixed(3)}, ${imageCount()} images`);
  } finally {
    await cap.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
