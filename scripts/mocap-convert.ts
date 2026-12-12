// Convert the curated BVH clips (scripts/mocap-selection.ts) into HumanoidClips, render contact sheets and write
// the catalog.
//
//   npx tsx scripts/mocap-convert.ts [--only=substr] [--no-render] [--review]
//
// Inputs : out/mocap-raw/<source>/<file>  (untrusted data: parsed as text only)
// Outputs: out/mocap/clips/<id>.json, out/mocap/sheets/<id>.png (3x3, the sheet the judge sees),
//          out/mocap/review/*.png (--review: 4-clip mosaics for eyeballing), out/mocap/convert.json (retarget info),
//          data/mocap/catalog.json, data/mocap/examples/*.json (2 trimmed examples)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deadJoints, parseBvh } from '../src/humanoid/mocap/bvh.js';
import { retargetBvh, type RetargetInfo } from '../src/humanoid/mocap/retarget.js';
import type { HumanoidClip } from '../src/humanoid/types.js';
import { CLIPS, LICENSES, type ClipSpec } from './mocap-selection.js';

const args = process.argv.slice(2);
const only = args.find((a) => a.startsWith('--only='))?.slice(7);
const render = !args.includes('--no-render');
const review = args.includes('--review');

const RAW = 'out/mocap-raw';
const OUT = 'out/mocap';
for (const d of [`${OUT}/clips`, `${OUT}/sheets`, `${OUT}/review`, 'data/mocap/examples']) mkdirSync(d, { recursive: true });

/** The render page frames the whole root path and fogs beyond ~9 m, so long walks vanish: show them in place. */
export function inPlace(clip: HumanoidClip): HumanoidClip {
  return { ...clip, id: `${clip.id}-inplace`, keys: clip.keys.map((k) => ({ ...k, root: { ...k.root, x: 0, z: 0 } })) };
}

export function rootSpread(clip: HumanoidClip): number {
  const xs = clip.keys.map((k) => k.root.x);
  const zs = clip.keys.map((k) => k.root.z);
  return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs));
}

export const SHEET_TRAVEL_LIMIT_M = 2.5;

async function main() {
  const specs = CLIPS.filter((c) => !only || c.id.includes(only));
  const converted: Array<{ spec: ClipSpec; clip: HumanoidClip; info: RetargetInfo }> = [];
  for (const spec of specs) {
    const path = join(RAW, spec.source, spec.file);
    if (!existsSync(path)) {
      console.warn(`missing ${path}, skipped`);
      continue;
    }
    const bvh = parseBvh(readFileSync(path, 'utf8'));
    const dead = deadJoints(bvh);
    if (dead.length) {
      console.warn(`${spec.id}: dead (all-zero) channels on ${dead.join(', ')}; skipped`);
      continue;
    }
    const { clip, info } = retargetBvh(bvh, { id: spec.id, prompt: spec.prompt, startS: spec.startS, endS: spec.endS });
    writeFileSync(`${OUT}/clips/${spec.id}.json`, JSON.stringify(clip));
    converted.push({ spec, clip, info });
    const lv = Object.entries(info.limitViolations).map(([j, f]) => `${j}:${Math.round(f * 100)}%`).join(' ');
    console.log(`${spec.id.padEnd(34)} ${(clip.durationMs / 1000).toFixed(1)}s scale=${info.scale.toFixed(4)} ref=${info.refFrame} spread=${rootSpread(clip).toFixed(2)}m ${lv ? `limits ${lv}` : ''}`);
  }

  writeFileSync(`${OUT}/convert.json`, JSON.stringify(converted.map(({ spec, info }) => ({ id: spec.id, info })), null, 1));

  if (!only) {
    const catalog = converted.map(({ spec, clip }) => ({
      id: spec.id,
      source: spec.source,
      file: spec.file,
      label: spec.label,
      style: spec.style,
      description: spec.description,
      prompt: spec.prompt,
      durationMs: clip.durationMs,
      ...(spec.startS !== undefined || spec.endS !== undefined ? { trimS: [spec.startS ?? 0, spec.endS ?? null] } : {}),
      license: LICENSES[spec.source],
    }));
    writeFileSync('data/mocap/catalog.json', JSON.stringify(catalog, null, 1) + '\n');
    // Two small examples (<= 6 s), rounded to keep them compact.
    for (const id of ['bandai_bye_happy', 'cmu_143_18_sit_getup']) {
      const c = converted.find((x) => x.spec.id === id);
      if (!c) continue;
      // 15 fps (every other key) and 0.1 deg rounding keep the committed examples small.
      const keys = c.clip.keys.filter((k, i) => k.tMs <= 6000 && i % 2 === 0).map((k) => ({
        ...k,
        joints: Object.fromEntries(Object.entries(k.joints).map(([j, e]) => [j, e.map((v) => Math.round(v * 10) / 10)])),
      }));
      const ex = { ...c.clip, durationMs: keys[keys.length - 1].tMs, keys, source: c.spec.source, license: LICENSES[c.spec.source] };
      writeFileSync(`data/mocap/examples/${id}.json`, JSON.stringify(ex) + '\n');
    }
  }

  if (!render) return;
  const { createCapturer } = await import('../src/humanoid/capture.js');
  const sharp = (await import('sharp')).default;
  const cap = await createCapturer();
  try {
    const reviewTiles: Buffer[] = [];
    for (const { spec, clip } of converted) {
      const shown = rootSpread(clip) > SHEET_TRAVEL_LIMIT_M ? inPlace(clip) : clip;
      writeFileSync(`${OUT}/sheets/${spec.id}.png`, await cap.contactSheet(shown));
      if (review) reviewTiles.push(await cap.contactSheet({ ...shown, prompt: `${spec.id}: ${spec.prompt}` }, { cols: 6, rows: 1, tileWidth: 200 }));
    }
    for (let i = 0; i < reviewTiles.length; i += 4) {
      const group = reviewTiles.slice(i, i + 4);
      const metas = await Promise.all(group.map((b) => sharp(b).metadata()));
      const W = Math.max(...metas.map((m) => m.width!));
      const H = metas.reduce((a, m) => a + m.height!, 0);
      let top = 0;
      const comp = group.map((b, k) => {
        const c = { input: b, left: 0, top };
        top += metas[k].height!;
        return c;
      });
      await sharp({ create: { width: W, height: H, channels: 3, background: '#ffffff' } }).composite(comp).png().toFile(`${OUT}/review/review-${String(i / 4).padStart(2, '0')}.png`);
    }
  } finally {
    await cap.close();
  }
}

if (process.argv[1]?.endsWith('mocap-convert.ts')) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
