// Step 1 of the image-keys feasibility probe: what do the image models draw for a key pose?
//
//   npx tsx scripts/imagekeys-images.ts --models [--yes]     one text-only image per model (same pose) -> pick a model
//   npx tsx scripts/imagekeys-images.ts --compare --model M [--size 1024x1536] [--quality low] [--yes]
//        4 key poses x (a) text-only generation vs (b) EDIT conditioned on our mannequin render (rest pose)
//
// Prints a cost estimate and stops unless --yes. Images -> out/imagekeys/images/, log -> out/imagekeys/images/log.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createCapturer } from '../src/humanoid/capture.js';
import { DEFAULT_POSE } from '../src/humanoid/poses.js';
import { composePose } from '../src/humanoid/compile.js';
import { editPrompt, generateImage, textPrompt, type ImageQuality, type ImageResult } from '../src/humanoid/imagekeys/images.js';
import { guardBudget, poseClip, spend } from '../src/humanoid/imagekeys/ledger.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const has = (f: string) => argv.includes(f);
const val = (f: string, d?: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);

const DIR = 'out/imagekeys/images';
mkdirSync(DIR, { recursive: true });
const LOG = `${DIR}/log.json`;
const log: any[] = existsSync(LOG) ? JSON.parse(readFileSync(LOG, 'utf8')) : [];
const save = () => writeFileSync(LOG, JSON.stringify(log, null, 1));

const PROBE_POSES = [
  { id: 'wave', text: 'right hand raised beside the head, waving, the left arm hanging relaxed' },
  { id: 'bow', text: 'a deep polite bow from the waist, torso bent forward about 60 degrees, arms hanging, legs straight' },
  { id: 'sit', text: 'sitting on the floor with both legs stretched out straight in front, hands resting on the floor beside the hips' },
  { id: 'yawn', text: 'both arms stretched straight up overhead, yawning, head tilted slightly back' },
];

const MODELS = ['gpt-image-2', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'];
const EST_PER_IMAGE = 0.06; // conservative until measured (low quality 1024x1536)

function record(tag: string, r: ImageResult, extra: Record<string, unknown>) {
  spend({ kind: `image-${r.mode}`, model: r.model, costUsd: r.costUsd, latencyMs: r.latencyMs, note: tag });
  log.push({ tag, model: r.model, mode: r.mode, usage: r.usage, costUsd: r.costUsd, latencyMs: Math.round(r.latencyMs), bytes: r.png.length, ...extra });
  save();
  console.log(`  ${tag}: ${r.model} ${r.mode} ${Math.round(r.latencyMs)} ms $${r.costUsd.toFixed(4)} usage=${JSON.stringify(r.usage)}`);
}

async function main() {
  const size = val('--size', '1024x1536')!;
  const quality = val('--quality', 'low') as ImageQuality;
  if (has('--models')) {
    const models = val('--only')?.split(',') ?? MODELS;
    const est = models.length * EST_PER_IMAGE;
    console.log(`[images] --models: ${models.length} images (${size}, ${quality}) ~$${est.toFixed(2)}`);
    if (!has('--yes')) return console.log('  dry run: add --yes');
    guardBudget(est);
    await Promise.all(
      models.map(async (m) => {
        try {
          const r = await generateImage({ model: m, prompt: textPrompt(PROBE_POSES[0].text), size, quality });
          writeFileSync(`${DIR}/model-${m}-${quality}-${size}.png`, r.png);
          record(`model:${m}`, r, { pose: 'wave', size, quality });
        } catch (e) {
          console.log(`  ${m}: ERROR ${(e as Error).message}`);
          log.push({ tag: `model:${m}`, error: (e as Error).message });
          save();
        }
      }),
    );
    return;
  }
  if (has('--compare')) {
    const model = val('--model', 'gpt-image-2.6-flare')!;
    const poses = PROBE_POSES.filter((p) => !val('--poses') || val('--poses')!.split(',').includes(p.id));
    const est = poses.length * 2 * EST_PER_IMAGE;
    console.log(`[images] --compare ${model}: ${poses.length} poses x (text, edit) = ${poses.length * 2} images ~$${est.toFixed(2)}`);
    if (!has('--yes')) return console.log('  dry run: add --yes');
    guardBudget(est);
    // render our mannequin at rest (front34 = the view the style prompt asks for)
    const cap = await createCapturer();
    let restPng: Buffer;
    try {
      [restPng] = await cap.frames(poseClip('rest', composePose(DEFAULT_POSE).joints), [0], { view: 'front34', width: 512, height: 768 });
    } finally {
      await cap.close();
    }
    writeFileSync(`${DIR}/our-rest.png`, restPng);
    await Promise.all(
      poses.map(async (p) => {
        for (const mode of ['text', 'edit'] as const) {
          try {
            const r = await generateImage({ model, prompt: mode === 'text' ? textPrompt(p.text) : editPrompt(p.text), images: mode === 'edit' ? [restPng] : undefined, size, quality });
            writeFileSync(`${DIR}/cmp-${p.id}-${mode}.png`, r.png);
            record(`cmp:${p.id}:${mode}`, r, { pose: p.id, size, quality });
          } catch (e) {
            console.log(`  ${p.id}/${mode}: ERROR ${(e as Error).message}`);
          }
        }
      }),
    );
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
