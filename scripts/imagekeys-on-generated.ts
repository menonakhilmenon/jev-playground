// Step 2b of the image-keys probe: run the extractors on the GENERATED key images from step 1 (no ground truth) and
// render each extracted pose on our mannequin next to the image, for a visual plausibility check.
//
//   npx tsx scripts/imagekeys-on-generated.ts [--methods mediapipe,bins,hybrid,vlm] [--yes]
//
// -> out/imagekeys/generated/sheet.png (rows: image | one render per method), out/imagekeys/generated/results.json
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';
import { createCapturer } from '../src/humanoid/capture.js';
import { extractPose, hybridExtraction, type ExtractMethod, type Extraction } from '../src/humanoid/imagekeys/extract.js';
import { createPoseLandmarker } from '../src/humanoid/imagekeys/mediapipe.js';
import { guardBudget, poseClip, spend } from '../src/humanoid/imagekeys/ledger.js';

if (!process.env.OPENAI_API_KEY && existsSync('.env')) process.loadEnvFile('.env');
const argv = process.argv.slice(2);
const has = (f: string) => argv.includes(f);
const val = (f: string, d?: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
const METHODS = val('--methods', 'mediapipe,bins,hybrid,vlm')!.split(',') as ExtractMethod[];
const SRC = 'out/imagekeys/images';
const DIR = 'out/imagekeys/generated';
mkdirSync(DIR, { recursive: true });
const CACHE = `${DIR}/cache.json`;
const cache: Record<string, Extraction> = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, 'utf8')) : {};

async function main() {
  const files = readdirSync(SRC).filter((f) => /^cmp-.*\.png$/.test(f)).sort();
  const paid = METHODS.includes('vlm') ? files.filter((f) => !cache[`${f}:vlm`]).length * 0.02 : 0;
  console.log(`[generated] ${files.length} images x ${METHODS.join(',')} ~$${(paid + files.length * 0.0005).toFixed(3)}`);
  if (!has('--yes')) return console.log('  dry run: add --yes');
  guardBudget(paid + files.length * 0.0005);
  const mp = await createPoseLandmarker();
  try {
    for (const f of files) {
      const png = readFileSync(`${SRC}/${f}`);
      for (const m of METHODS) {
        const k = `${f}:${m}`;
        if (cache[k]) continue;
        if (m === 'hybrid') {
          if (cache[`${f}:mediapipe`] && cache[`${f}:bins`]) cache[k] = hybridExtraction(cache[`${f}:mediapipe`], cache[`${f}:bins`]);
          continue;
        }
        const r = await extractPose(m, png, { mp });
        if (r.costUsd > 0) spend({ kind: `extract-${m}`, model: m, costUsd: r.costUsd, latencyMs: r.latencyMs, note: f });
        const d = r.detail as Record<string, unknown> | undefined;
        cache[k] = { ...r, detail: d ? { ...d, image: undefined } : undefined };
        writeFileSync(CACHE, JSON.stringify(cache));
      }
    }
    for (const f of files) if (!cache[`${f}:hybrid`] && cache[`${f}:mediapipe`] && cache[`${f}:bins`]) cache[`${f}:hybrid`] = hybridExtraction(cache[`${f}:mediapipe`], cache[`${f}:bins`]);
    writeFileSync(CACHE, JSON.stringify(cache));
  } finally {
    await mp.close();
  }
  const cap = await createCapturer();
  try {
    const W = 220, H = 330, top = 24;
    const comps: { input: Buffer; left: number; top: number }[] = [];
    for (const [ri, f] of files.entries()) {
      comps.push({ input: await sharp(readFileSync(`${SRC}/${f}`)).resize(W, H, { fit: 'contain', background: '#fff' }).toBuffer(), left: 0, top: top + ri * H });
      for (const [mi, m] of METHODS.entries()) {
        const r = cache[`${f}:${m}`];
        if (!r) continue;
        const [png] = await cap.frames(poseClip(`${f}-${m}`, r.joints), [0], { view: 'front34', width: W, height: H });
        comps.push({ input: png, left: (mi + 1) * W, top: top + ri * H });
      }
      comps.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="20"><text x="6" y="15" font-family="Helvetica" font-size="13">${f.replace('.png', '')}</text></svg>`), left: 0, top: top + ri * H });
    }
    comps.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${(METHODS.length + 1) * W}" height="${top}">${['generated image', ...METHODS].map((m, i) => `<text x="${i * W + 8}" y="17" font-family="Helvetica" font-size="14">${m}</text>`).join('')}</svg>`), left: 0, top: 0 });
    await sharp({ create: { width: (METHODS.length + 1) * W, height: top + files.length * H, channels: 3, background: '#fff' } }).composite(comps).png().toFile(`${DIR}/sheet.png`);
  } finally {
    await cap.close();
  }
  writeFileSync(`${DIR}/results.json`, JSON.stringify(Object.fromEntries(Object.entries(cache).map(([k, v]) => [k, { latencyMs: Math.round(v.latencyMs), costUsd: v.costUsd, ok: v.ok, confidence: v.confidence, detail: v.detail }])), null, 1));
  console.log(`[generated] sheet -> ${DIR}/sheet.png`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
