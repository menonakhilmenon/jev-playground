// MediaPipe Pose Landmarker (Apache-2.0) in headless Chrome, for pose extraction from images. Node-only.
// No npm dependency: the page loads @mediapipe/tasks-vision from the jsDelivr CDN, and the pose model
// (pose_landmarker_heavy.task, Apache-2.0, from Google's model bucket) is downloaded once into out/imagekeys/models/.
//
//   const mp = await createPoseLandmarker();
//   const r = await mp.detect(pngBuffer);   // { world: 33 landmarks (m), image: 33 normalized landmarks } | null
//   await mp.close();
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { MpLandmark } from './landmarks.js';

export const TASKS_VISION_VERSION = '1.4.0';
export const TASKS_VISION_CDN = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${TASKS_VISION_VERSION}`;
export const POSE_MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/latest/pose_landmarker_heavy.task';
export const POSE_MODEL_PATH = 'out/imagekeys/models/pose_landmarker_heavy.task';

export interface PoseDetection { world: MpLandmark[]; image: MpLandmark[]; latencyMs: number }

export interface PoseLandmarker {
  detect(png: Buffer): Promise<PoseDetection | null>;
  close(): Promise<void>;
}

async function ensureModel(): Promise<Buffer> {
  if (!existsSync(POSE_MODEL_PATH)) {
    mkdirSync('out/imagekeys/models', { recursive: true });
    const res = await fetch(POSE_MODEL_URL);
    if (!res.ok) throw new Error(`pose model download failed: HTTP ${res.status}`);
    writeFileSync(POSE_MODEL_PATH, Buffer.from(await res.arrayBuffer()));
  }
  return readFileSync(POSE_MODEL_PATH);
}

const ORIGIN = 'http://imagekeys.local';
const PAGE = `<!doctype html><html><body><script type="module">
import { FilesetResolver, PoseLandmarker } from '${TASKS_VISION_CDN}/vision_bundle.mjs';
window.__mp = { ready: false, error: null };
try {
  const fileset = await FilesetResolver.forVisionTasks('${TASKS_VISION_CDN}/wasm');
  const lm = await PoseLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: '${ORIGIN}/model.task', delegate: 'CPU' },
    runningMode: 'IMAGE', numPoses: 1, minPoseDetectionConfidence: 0.3, minPosePresenceConfidence: 0.3,
  });
  window.__mp.detect = async (dataUrl) => {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const t0 = performance.now();
    const r = lm.detect(img);
    const ms = performance.now() - t0;
    if (!r.worldLandmarks?.length) return null;
    const plain = (xs) => xs.map((p) => ({ x: p.x, y: p.y, z: p.z, visibility: p.visibility }));
    return { world: plain(r.worldLandmarks[0]), image: plain(r.landmarks[0]), latencyMs: ms };
  };
  window.__mp.ready = true;
} catch (e) { window.__mp.error = String(e && e.stack || e); }
</script></body></html>`;

export async function createPoseLandmarker(): Promise<PoseLandmarker> {
  const model = await ensureModel();
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    await page.route(`${ORIGIN}/**`, (route) => {
      const u = route.request().url();
      if (u.endsWith('/model.task')) return route.fulfill({ status: 200, body: model, contentType: 'application/octet-stream' });
      return route.fulfill({ status: 200, body: PAGE, contentType: 'text/html' });
    });
    await page.goto(`${ORIGIN}/index.html`);
    await page.waitForFunction(() => {
      const m = (window as unknown as { __mp?: { ready: boolean; error: string | null } }).__mp;
      return !!m && (m.ready || !!m.error);
    }, null, { timeout: 120_000 });
    const err = await page.evaluate(() => (window as unknown as { __mp: { error: string | null } }).__mp.error);
    if (err) throw new Error(`MediaPipe init failed: ${err}`);
    return {
      async detect(png: Buffer) {
        const url = `data:image/png;base64,${png.toString('base64')}`;
        return page.evaluate((u) => (window as unknown as { __mp: { detect(u: string): Promise<PoseDetection | null> } }).__mp.detect(u), url);
      },
      async close() {
        await browser.close().catch(() => {});
      },
    };
  } catch (e) {
    await browser.close().catch(() => {});
    throw e;
  }
}
